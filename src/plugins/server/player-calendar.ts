/**
 * @file A player's calendar (spec 04, `player_calendar`): the days a player played on, by the
 * server time of the records, kept beside `player_days` (the days a packet was stored on, which do
 * not move). The time of a record, the one or two days an accepted packet writes, its statements in
 * the packet's batch, and the deletes of an id's rows. No I/O: the statements are only prepared
 * here; nothing here throws on a packet `checkPacket` passed.
 */
import { isCrash, type Packet, type PacketRecord } from "../../protocol";
import { calendarBackDays, calendarPacketDays, playerDaysKept } from "./bounds";
import { addDays, dayMs, dayOf } from "./calendar";
import { keptDays } from "./forget/sql";
import { gate, gateOf } from "./packet-gate";
import type { CalendarDay, PlayerFacts } from "./types";

/** Milliseconds in one second: the unit of a packet's time fields is the second. */
const secondMs = 1000;

/**
 * Whether an `ago` is a late one: a finite number above 0.
 *
 * @param ago - The value of `a.ago` of a `session.end`.
 * @returns True for a finite number above 0.
 */
function isLateAgo(ago: unknown): ago is number {
  return typeof ago === "number" && Number.isFinite(ago) && ago > 0;
}

/**
 * The milliseconds a late `session.end` takes off its time: its `ago` (the seconds since the killed
 * session was last alive) when that is a finite number above 0; nothing for any other record, and
 * for an `ago` that is negative, zero, `null` or not a number.
 *
 * @param record - The record.
 * @returns The milliseconds.
 */
function agoOf(record: PacketRecord): number {
  if (record.name !== "session.end") return 0;
  const { ago } = record.a;
  return isLateAgo(ago) ? Math.round(ago * secondMs) : 0;
}

/**
 * Server time of a record, ms: the time the packet was received, less the wait on the phone
 * (`held`), less the record's place before the packing (`sentAfter - t`), and for a late
 * `session.end` less its `ago`. Without `held` the wait is not known and is left out. No phone wall
 * clock is read. The one formula of a record's time: the calendar at ingest and the `at` of a read
 * row.
 *
 * @param packet - The packet's time fields.
 * @param packet.sentAfter - Seconds from the session start to the packing of the packet.
 * @param packet.held - Seconds the packet waited on the phone, if known.
 * @param record - One of its records.
 * @param receivedAt - Server time the packet was received, ms.
 * @returns The time, ms.
 * @example
 * recordAt({ sentAfter: 5, held: 0 }, { name: "session.end", t: 0, sev: "info", by: "app", a: { status: "abnormal", ago: 43_200 } }, Date.parse("2026-12-13T09:00:00Z")); // Date.parse("2026-12-12T20:59:55Z")
 */
export function recordAt(
  packet: { sentAfter: number; held?: number },
  record: PacketRecord,
  receivedAt: number
): number {
  const waited = Math.round((packet.held ?? 0) * secondMs);
  const before = Math.round((packet.sentAfter - record.t) * secondMs);
  return receivedAt - waited - before - agoOf(record);
}

/** One time of a packet, with the flags of the record it is the time of. */
type Moment = { at: number; crashed: boolean; paid: boolean };

/**
 * Whether a record is the end of a session that crashed: a `session.end` whose status is a crash.
 *
 * @param record - The record.
 * @returns True for a crashed end.
 */
function isCrashEnd(record: PacketRecord): boolean {
  return (
    record.name === "session.end" && typeof record.a.status === "string" && isCrash(record.a.status)
  );
}

/**
 * The times of a packet: one per record, or for a packet with no records the time it was packed.
 *
 * @param packet - The packet.
 * @param receivedAt - Server time it was received, ms.
 * @returns The times.
 */
function momentsOf(packet: Packet, receivedAt: number): Moment[] {
  if (packet.records.length === 0) {
    return [
      { at: receivedAt - Math.round((packet.held ?? 0) * secondMs), crashed: false, paid: false }
    ];
  }
  return packet.records.map(record => ({
    at: recordAt(packet, record, receivedAt),
    crashed: isCrashEnd(record),
    paid: record.name === "purchase.done"
  }));
}

/**
 * The newest `calendarPacketDays` days, the flags of every older day OR-ed into the oldest kept.
 *
 * @param days - The days, oldest first.
 * @returns The days kept, oldest first.
 */
function newestDays(days: readonly CalendarDay[]): CalendarDay[] {
  const cut = days.length - calendarPacketDays;
  if (cut <= 0) return [...days];
  const folded = days.slice(0, cut + 1);
  const crashed = folded.some(day => day.crashed);
  const paid = folded.some(day => day.paid);
  // Keep the newest days; the oldest kept one takes the flags of the folded days.
  return days
    .slice(cut)
    .map((kept, index) => (index === 0 ? { day: kept.day, crashed, paid } : kept));
}

/**
 * The calendar days of one accepted packet: the UTC day of the server time of each record
 * (`recordAt`), or of its packing for a packet with no records. A time that is not a finite number
 * from the first millisecond of `calendarBackDays` days before `today` to the last millisecond of
 * `today` counts on `today`; the bound is checked in milliseconds before any day is worked out, so
 * no number `checkPacket` lets through can throw. A day is `crashed` when a `session.end` whose
 * status is a crash fell on it, `paid` when a `purchase.done` did. More than `calendarPacketDays`
 * days: the newest stay, and the flags of the older ones count on the oldest that stays.
 *
 * @param packet - The packet, as `checkPacket` cleaned it.
 * @param receivedAt - Server time it was received, ms.
 * @param today - The handler's day, `YYYY-MM-DD`.
 * @returns 1 or 2 days, oldest first.
 * @example
 * calendarOf(lateEndPacket, Date.parse("2026-12-13T09:00:00Z"), "2026-12-13"); // [{ day: "2026-12-12", crashed: true, paid: false }, { day: "2026-12-13", crashed: false, paid: false }]
 */
export function calendarOf(packet: Packet, receivedAt: number, today: string): CalendarDay[] {
  // The bound, in ms: the first moment of the furthest day back and the last moment of today.
  const first = Date.parse(`${addDays(today, -calendarBackDays)}T00:00:00Z`);
  const last = Date.parse(`${today}T00:00:00Z`) + dayMs - 1;

  // Each time on its day, or on today outside the bound; the flags of a day OR-ed.
  const byDay = new Map<string, CalendarDay>();
  for (const moment of momentsOf(packet, receivedAt)) {
    const inside = Number.isFinite(moment.at) && moment.at >= first && moment.at <= last;
    const day = inside ? dayOf(moment.at) : today;
    const known = byDay.get(day);
    byDay.set(day, {
      day,
      crashed: moment.crashed || (known?.crashed ?? false),
      paid: moment.paid || (known?.paid ?? false)
    });
  }

  // Oldest first, at most `calendarPacketDays` of them.
  const days = [...byDay.values()].toSorted((left, right) => left.day.localeCompare(right.day));
  return newestDays(days);
}

/**
 * The calendar statements of one accepted packet, for its batch: for each day one
 * `INSERT OR IGNORE` that carries the flags, and for a day with a flag one `UPDATE` that raises the
 * flags of a row that was already there. Each is gated on the packet row this very request wrote,
 * so a repeat writes nothing; the day is the played day of `facts.calendar`, never the stored day.
 * An entry writes at most 1 row, a packet at most `calendarPacketDays`.
 *
 * @param database - The game database of the request.
 * @param facts - The packet's player facts.
 * @returns The statements: 1 or 2 per day.
 * @example
 * calendarStatements(database, { ...facts, calendar: [{ day: "2026-12-12", crashed: true, paid: false }, { day: "2026-12-13", crashed: false, paid: false }] }).length; // 3
 */
export function calendarStatements(
  database: D1Database,
  facts: PlayerFacts
): D1PreparedStatement[] {
  return facts.calendar.flatMap(entry => {
    // The flags as 0 or 1, the values of the columns.
    const crashed = entry.crashed ? 1 : 0;
    const paid = entry.paid ? 1 : 0;

    // The row of the day, once.
    const insert = database
      .prepare(
        `INSERT OR IGNORE INTO player_calendar (day, player, version, crashed, paid) SELECT ?, ?, ?, ?, ? WHERE ${gate}`
      )
      .bind(entry.day, facts.player, facts.version, crashed, paid, ...gateOf(facts));

    // A day with a flag also raises the flags of a row that was already there.
    if (crashed === 0 && paid === 0) return [insert];
    const flags = database
      .prepare(
        `UPDATE player_calendar SET crashed = MAX(crashed, ?), paid = MAX(paid, ?) WHERE day = ? AND player = ? AND (crashed < ? OR paid < ?) AND ${gate}`
      )
      .bind(crashed, paid, entry.day, facts.player, crashed, paid, ...gateOf(facts));
    return [insert, flags];
  });
}

/**
 * The deletes of the `player_calendar` rows of a list of ids, as text and values (the sweep adds its
 * gate to the text): the 33 days a statement reads (`keptDays`, today and the day after included)
 * by the key, then every older day. Together they cover every day up to the day after `today`; a
 * calendar day is never later than the handler's day. The first binds 33 days and the ids, the
 * second one day and the ids.
 *
 * @param ids - The player ids.
 * @param today - Server UTC day.
 * @returns The two deletes.
 * @example
 * calendarDrops(["Qm3x0c1bq7yJfT2aV9dKzA"], "2026-12-13").map(drop => drop.values.length); // [34, 2]
 */
export function calendarDrops(
  ids: readonly string[],
  today: string
): { sql: string; values: string[] }[] {
  const days = keptDays(today);
  const list = ids.map(() => "?").join(", ");
  return [
    {
      sql: `DELETE FROM player_calendar WHERE day IN (${days.map(() => "?").join(", ")}) AND player IN (${list})`,
      values: [...days, ...ids]
    },
    {
      sql: `DELETE FROM player_calendar WHERE day < ? AND player IN (${list})`,
      values: [addDays(today, 1 - playerDaysKept), ...ids]
    }
  ];
}

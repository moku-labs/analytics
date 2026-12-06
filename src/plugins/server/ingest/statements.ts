/**
 * @file The one `batch()` of an accepted packet (spec 02 ingest step 7, spec 04): the packet row,
 * the day's first id, the player statements, the pending counters, and the read of the day's
 * count. Every statement is `INSERT OR IGNORE` or gated, so a repeat writes no row. Each statement
 * that keys a row of `packets`, `days` or `player_days` by the day uses the stored day
 * (`storedDay`, delta spec A3), which never goes back.
 */
import type { CheckResult } from "../../../protocol";
import {
  gate,
  gateOf,
  type PlayerFacts,
  pairStatements,
  playerStatements,
  storedDay
} from "../players/sql";
import { storeColumn } from "../store/api";
import { pendingStatement } from "./pending";

/** The `ok` verdict of `checkPacket`. */
type Clean = Extract<CheckResult, { verdict: "ok" }>;

/**
 * What the batch of one accepted packet needs besides the database.
 *
 * @example
 * const input: PacketInput = { clean, facts, pending: undefined };
 */
export type PacketInput = {
  /** The `ok` verdict: the clean packet, its cells, errors, steps and flags. */
  clean: Clean;
  /** The packet's player facts: day, week, month, `received_at`, flags. */
  facts: PlayerFacts;
  /** The pending counters that ride along, or `undefined`. */
  pending: Readonly<Record<string, number>> | undefined;
};

/**
 * The insert of the packet row. `install_week` is the player's first week when the player is
 * known, else this week; `country` is `from.region`.
 *
 * @param database - The game database.
 * @param input - The packet.
 * @returns The statement; its `meta.changes` tells `accepted` from `duplicate`.
 */
function packetStatement(database: D1Database, input: PacketInput): D1PreparedStatement {
  const { clean, facts } = input;
  const { packet, from, session } = clean.packet;
  return database
    .prepare(
      `INSERT OR IGNORE INTO packets (packet, day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, body) VALUES (?, ${storedDay}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT first_week FROM players WHERE player = ?), ?), ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)`
    )
    .bind(
      packet,
      facts.day,
      facts.receivedAt,
      clean.packet.schema,
      from.version,
      from.build,
      from.platform,
      from.os,
      from.device,
      from.ramGb,
      from.locale,
      from.region,
      facts.player,
      facts.player,
      facts.week,
      session.sample,
      session.id,
      clean.packet.records.length,
      clean.packet.dropped,
      JSON.stringify(clean.facts),
      clean.errors.length > 0 ? JSON.stringify(clean.errors) : "",
      clean.steps,
      storeColumn(JSON.stringify(clean.packet))
    );
}

/**
 * The statements of one accepted packet, in batch order. The first one's `meta.changes` tells
 * `accepted` from `duplicate`; the last one reads `first` and `last`, the day's first and the
 * table's last packet id, so `last - first + 1` is today's count (right for a duplicate too).
 *
 * @param database - The game database.
 * @param input - The packet, its facts and the pending counters.
 * @returns The statements.
 * @example
 * const results = await database.batch(packetStatements(database, { clean, facts, pending }));
 */
export function packetStatements(database: D1Database, input: PacketInput): D1PreparedStatement[] {
  const { facts, pending } = input;
  return [
    packetStatement(database, input),
    database
      .prepare(
        `INSERT OR IGNORE INTO days (day, first_id) SELECT ${storedDay}, last_insert_rowid() WHERE changes() > 0`
      )
      .bind(facts.day),
    ...playerStatements(database, facts),
    ...pairStatements(
      database,
      input.clean.errors.map(entry => entry.raw),
      facts
    ),
    ...(pending ? [pendingStatement(database, pending, gate, gateOf(facts))] : []),
    database
      .prepare(
        `SELECT (SELECT first_id FROM days WHERE day = ${storedDay}) AS first, (SELECT MAX(id) FROM packets) AS last`
      )
      .bind(facts.day)
  ];
}

/**
 * Characters of a quarantined body that are kept (N9): enough to read the first records.
 *
 * @example
 * text.slice(0, quarantineBodyChars);
 */
export const quarantineBodyChars = 4000;

/**
 * What one quarantine row holds besides the body.
 *
 * @example
 * const row: QuarantineInput = { day: "2026-12-05", receivedAt: 1796472000000, reason: "unknown-name", detail: "shop.opened", schema: "1-0-0", version: "1.0.3", build: 31, platform: "android", text, size: 3100 };
 */
export type QuarantineInput = {
  /** Server UTC day. */
  day: string;
  /** Server time, ms. */
  receivedAt: number;
  /** The quarantine reason of `checkPacket`. */
  reason: string;
  /** What exactly. */
  detail: string;
  /** Schema version of the envelope. */
  schema: string;
  /** App version. */
  version: string;
  /** Build number. */
  build: number;
  /** Platform. */
  platform: string;
  /** The body as sent; cut to `quarantineBodyChars` here. */
  text: string;
  /** The body's size in bytes. */
  size: number;
};

/**
 * The insert of one quarantine row: one written row, no index.
 *
 * @param database - The game database.
 * @param row - The row.
 * @returns The statement.
 * @example
 * await database.batch([quarantineStatement(database, row)]);
 */
export function quarantineStatement(
  database: D1Database,
  row: QuarantineInput
): D1PreparedStatement {
  return database
    .prepare(
      "INSERT INTO quarantine (day, received_at, reason, detail, schema, version, build, platform, size, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(
      row.day,
      row.receivedAt,
      row.reason,
      row.detail,
      row.schema,
      row.version,
      row.build,
      row.platform,
      row.size,
      row.text.slice(0, quarantineBodyChars)
    );
}

/**
 * Today's count from the last statement's row.
 *
 * @param row - `{ first, last }` as read, or `undefined`.
 * @param row.first - The day's first packet id, or `null` before the day's first packet.
 * @param row.last - The table's last packet id, or `null` on an empty table.
 * @returns The packets of the day.
 * @example
 * usedOf({ first: 41_201, last: 41_230 }); // 30
 */
export function usedOf(row: { first: number | null; last: number | null } | undefined): number {
  const first = row?.first;
  const last = row?.last;
  if (typeof first !== "number" || typeof last !== "number") return 0;
  return last - first + 1;
}

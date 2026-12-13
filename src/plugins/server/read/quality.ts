/**
 * @file The `quality` group of the read API (`summary`: build stage 4, `quarantine`: stage 6):
 * what the server did with the packets of a range, from `days` (accepted: each day's last id minus
 * its first), `counters` (the counters with no packet row and the receipt verdicts), the
 * `quarantine` rows by reason, the quality cells of `metrics` (the losses as two totals and, from
 * the `dropped.reason` cells, by reason) and the last retention `runs` row;
 * and `deletes` (stage 8): the `forget` rows and today's three delete counters, not the range's.
 * The three counters with no packet row are lower bounds: an isolate that dies loses its own.
 */
import { lossReasons, otherLoss } from "../../../protocol/losses";
import { deleteRowsName, overdueDays, readName, requestsName } from "../bounds";
import { addDays, dayOf } from "../calendar";
import { rowsOf } from "../sql";
import { none } from "../suppress";
import type { Page } from "../types";
import { isRange } from "./input";
import type {
  DroppedReason,
  QualitySummary,
  QuarantineRow,
  RangeInput,
  SummaryInput
} from "./types";

/** The id of the `player` block of a body as sent, up to 22 characters (the body is cut). */
const playerIdInBody = /("player"\s*:\s*\{\s*"id"\s*:\s*")[\w-]{1,22}/g;

/**
 * A quarantined body without the id of its `player` block: no answer but the three by-id methods
 * holds a player id (spec 04 "Read API"). Another shape of malformed body keeps what it holds;
 * `players.delete` removes such rows by the exact id.
 *
 * @param body - The stored body.
 * @returns The body with `"id":""` in place of the id.
 * @example
 * withoutPlayer('{"player":{"id":"Qm3x0c1bq7yJfT2aV9dKzA"}}'); // '{"player":{"id":""}}'
 */
export function withoutPlayer(body: string): string {
  return body.replaceAll(playerIdInBody, "$1");
}

/**
 * One page of `quality.quarantine`: the rows of the newest day of the range at or before the
 * cursor (the cursor is that day; the first page starts at `range.to`), newest first. A page is
 * one day: its rows are held under `limits.quarantineRows` at ingest, so a page has a named bound.
 * `undefined` for a cursor that is not a day of the range.
 *
 * @param database - The game database.
 * @param input - The project, the range and the cursor.
 * @returns The page, or `undefined` for a bad cursor.
 * @example
 * await queryQuarantine(database, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } }); // { rows: [ … ], more: true, cursor: "2026-12-03" }
 */
export async function queryQuarantine(
  database: D1Database,
  input: RangeInput
): Promise<Page<QuarantineRow> | undefined> {
  // Refuse a cursor that is not a day of the range.
  const { from } = input.range;
  const top = input.cursor ?? input.range.to;
  if (!isRange({ from, to: top }) || top > input.range.to) return;

  // Read the rows of the newest day up to the cursor, and the day before it, in one batch.
  const newest = "(SELECT MAX(day) FROM quarantine WHERE day >= ?1 AND day <= ?2)";
  const [rows, older] = await database.batch([
    database
      .prepare(
        `SELECT id, day, reason, detail, schema, version, build, platform, size, body FROM quarantine WHERE day = ${newest} ORDER BY id DESC`
      )
      .bind(from, top),
    database
      .prepare(`SELECT MAX(day) AS day FROM quarantine WHERE day >= ?1 AND day < ${newest}`)
      .bind(from, top)
  ]);

  // Build the page, with the older day as its cursor when one holds rows.
  const [next] = rowsOf<{ day: string | null }>(older);
  const page: Page<QuarantineRow> = {
    rows: rowsOf<QuarantineRow>(rows).map(row => ({ ...row, body: withoutPlayer(row.body) })),
    more: false
  };
  if (next?.day) return { ...page, more: true, cursor: next.day };
  return page;
}

/** A name and a number, as the grouped queries return them. */
type Named = { name: string; value: number };

/** A quality cell of `metrics`: its metric, `k1`, the summed count and packets. */
type QualityCell = { metric: string; k1: string; count: number; sessions: number };

/** The counters that are lower bounds, and say so in every answer. */
const approximate: QualitySummary["approximate"] = ["duplicate", "quarantined", "counted"];

/**
 * Today's value of a counter, over `?2` (the day).
 *
 * @param name - The counter.
 * @returns The SQL.
 */
function counter(name: string): string {
  return `COALESCE((SELECT value FROM counters WHERE day = ?2 AND name = '${name}'), 0)`;
}

/**
 * The statements of a summary, in one batch.
 *
 * @param database - The game database.
 * @param input - The project and the range.
 * @param today - Server UTC day: the day of the deletion counters.
 * @returns The statements: deletions, accepted, counters, quarantine reasons, cells, last
 * retention run.
 */
function summaryStatements(
  database: D1Database,
  input: SummaryInput,
  today: string
): D1PreparedStatement[] {
  const { from, to } = input.range;
  const ranged = (sql: string) => database.prepare(sql).bind(from, to);
  return [
    database
      .prepare(
        `SELECT (SELECT COUNT(*) FROM forget) AS pending,
           (SELECT COUNT(*) FROM forget WHERE day <= ?1) AS overdue,
           ${counter(requestsName)} AS requests, ${counter(deleteRowsName)} AS rows,
           ${counter(readName)} AS read`
      )
      .bind(addDays(today, -overdueDays), today),
    ranged(
      `SELECT COALESCE(SUM(COALESCE((SELECT MIN(n.first_id) FROM days n WHERE n.day > d.day),
         (SELECT MAX(id) + 1 FROM packets)) - d.first_id), 0) AS value
       FROM days d WHERE d.day >= ?1 AND d.day <= ?2`
    ),
    ranged(
      "SELECT name, SUM(value) AS value FROM counters WHERE day >= ?1 AND day <= ?2 GROUP BY name"
    ),
    ranged(
      "SELECT reason AS name, COUNT(*) AS value FROM quarantine WHERE day >= ?1 AND day <= ?2 GROUP BY reason"
    ),
    ranged(
      `SELECT metric, k1, SUM(count) AS count, SUM(sessions) AS sessions FROM metrics
       WHERE day >= ?1 AND day <= ?2
         AND metric IN ('packets.schema', 'sessions.clock', 'dropped.packets', 'dropped.records', 'dropped.reason')
       GROUP BY metric, k1 ORDER BY metric, k1`
    ),
    database.prepare("SELECT day, rows FROM runs WHERE kind = 'retention' ORDER BY id DESC LIMIT 1")
  ];
}

/**
 * The quarantined packets by reason: the rows kept, and the `quarantine.<reason>` counters.
 *
 * @param rows - The kept rows by reason.
 * @param counters - The counters by name.
 * @returns The reasons, sorted.
 */
function reasonsOf(
  rows: readonly Named[],
  counters: ReadonlyMap<string, number>
): QualitySummary["quarantine"] {
  const reasons = new Map(rows.map(row => [row.name, row.value]));
  for (const [name, value] of counters) {
    if (!name.startsWith("quarantine.")) continue;
    const reason = name.slice("quarantine.".length);
    reasons.set(reason, (reasons.get(reason) ?? 0) + value);
  }
  return [...reasons]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([reason, count]) => ({ reason, count }));
}

/**
 * The sums of one quality metric's cells by `k1`, as packets or as counts.
 *
 * @param cells - The quality cells.
 * @param metric - The metric.
 * @param packets - Sum the packets behind the cells (`sessions`), not the counts.
 * @returns `k1` -> the sum.
 */
function sumsOf(
  cells: readonly QualityCell[],
  metric: string,
  packets: boolean
): Map<string, number> {
  const sums = new Map<string, number>();
  for (const cell of cells) {
    if (cell.metric !== metric) continue;
    sums.set(cell.k1, (sums.get(cell.k1) ?? 0) + (packets ? cell.sessions : cell.count));
  }
  return sums;
}

/**
 * The losses by reason of the range: the `dropped.reason` cells summed by `k1`, the reasons with a
 * cell only, in the order of `lossReasons`, then `other`.
 *
 * @param cells - The quality cells.
 * @returns The reasons, `[]` when no cell of the range holds one.
 */
function droppedByOf(cells: readonly QualityCell[]): DroppedReason[] {
  const counts = sumsOf(cells, "dropped.reason", false);
  const packets = sumsOf(cells, "dropped.reason", true);
  const reasons: DroppedReason["reason"][] = [...lossReasons, otherLoss];
  return reasons
    .filter(reason => counts.has(reason))
    .map(reason => ({ reason, count: counts.get(reason) ?? 0, packets: packets.get(reason) ?? 0 }));
}

/**
 * Answers one checked `quality.summary` from the game database, in one `batch()`. Packet counts
 * are packets as stored; `dropped.records` is a count, multiplied by the sample like every count.
 * `droppedBy` is read from the `dropped.reason` cells, another metric: it cannot move the two
 * `dropped` totals, which stay read at `k1 = ''` of their own metrics.
 * `deletes` is the state of today, whatever the range (delta spec A5).
 *
 * @param database - The game database.
 * @param input - The input, checked by `isSummaryInput`.
 * @param today - Server UTC day, for `deletes`.
 * @returns The summary.
 * @example
 * await querySummary(database, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } });
 */
export async function querySummary(
  database: D1Database,
  input: SummaryInput,
  today = dayOf(Date.now())
): Promise<QualitySummary> {
  // Read everything the summary holds in one batch.
  const [deletes, accepted, counters, quarantine, cells, retention] = await database.batch(
    summaryStatements(database, input, today)
  );

  // Gather the counters, the quarantined packets by reason and the quality cells.
  const counted = new Map(rowsOf<Named>(counters).map(row => [row.name, row.value]));
  const counter = (name: string) => counted.get(name) ?? 0;
  const kept = rowsOf<Named>(quarantine);
  const reasons = reasonsOf(kept, counted);
  const keptPackets = kept.reduce((sum, row) => sum + row.value, 0);
  const quality = rowsOf<QualityCell>(cells);
  const clock = sumsOf(quality, "sessions.clock", true);
  const [run] = rowsOf<{ day: string; rows: number }>(retention);

  // Assemble the summary, one block per part of the answer.
  return {
    packets: {
      accepted: rowsOf<Named>(accepted)[0]?.value ?? 0,
      duplicate: counter("packets.duplicate"),
      quarantined: keptPackets + counter("packets.quarantined"),
      counted: counter("packets.counted")
    },
    quarantine: reasons,
    dropped: {
      packets: sumsOf(quality, "dropped.packets", true).get("") ?? 0,
      records: sumsOf(quality, "dropped.records", false).get("") ?? 0
    },
    droppedBy: droppedByOf(quality),
    schemas: [...sumsOf(quality, "packets.schema", true)].map(([schema, packets]) => ({
      schema,
      packets
    })),
    receipts: {
      valid: counter("receipts.valid"),
      duplicate: counter("receipts.duplicate"),
      invalid: counter("receipts.invalid"),
      unverified: counter("receipts.unverified")
    },
    clock: {
      server: clock.get("server") ?? 0,
      counter: clock.get("counter") ?? 0,
      device: clock.get("device") ?? 0
    },
    retention: run ? { lastRun: run.day, deletedPackets: run.rows } : none,
    approximate: [...approximate],
    deletes: rowsOf<QualitySummary["deletes"]>(deletes)[0] ?? {
      pending: 0,
      overdue: 0,
      requests: 0,
      rows: 0,
      read: 0
    }
  };
}

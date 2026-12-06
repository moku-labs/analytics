/**
 * @file The `quality` group of the read API (`summary`: build stage 4, `quarantine`: stage 6):
 * what the server did with the packets of a range, from `days` (accepted: each day's last id minus
 * its first), `counters` (the counters with no packet row and the receipt verdicts), the
 * `quarantine` rows by reason, the quality cells of `metrics` and the last retention `runs` row.
 * The three counters with no packet row are lower bounds: an isolate that dies loses its own.
 */
import { rowsOf } from "../projects/api";
import type { Page, QualitySummary, QuarantineRow, RangeInput, SummaryInput } from "../types";
import { isRange } from "./input";
import { none } from "./suppress";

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
  const { from } = input.range;
  const top = input.cursor ?? input.range.to;
  if (!isRange({ from, to: top }) || top > input.range.to) return;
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
 * The statements of a summary, in one batch.
 *
 * @param database - The game database.
 * @param input - The project and the range.
 * @returns The statements: accepted, counters, quarantine reasons, cells, last retention run.
 */
function summaryStatements(database: D1Database, input: SummaryInput): D1PreparedStatement[] {
  const { from, to } = input.range;
  const ranged = (sql: string) => database.prepare(sql).bind(from, to);
  return [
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
         AND metric IN ('packets.schema', 'sessions.clock', 'dropped.packets', 'dropped.records')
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
 * Answers one checked `quality.summary` from the game database, in one `batch()`. Packet counts
 * are packets as stored; `dropped.records` is a count, multiplied by the sample like every count.
 *
 * @param database - The game database.
 * @param input - The input, checked by `isSummaryInput`.
 * @returns The summary.
 * @example
 * await querySummary(database, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } });
 */
export async function querySummary(
  database: D1Database,
  input: SummaryInput
): Promise<QualitySummary> {
  const [accepted, counters, quarantine, cells, retention] = await database.batch(
    summaryStatements(database, input)
  );
  const counted = new Map(rowsOf<Named>(counters).map(row => [row.name, row.value]));
  const counter = (name: string) => counted.get(name) ?? 0;
  const reasons = reasonsOf(rowsOf<Named>(quarantine), counted);
  const quality = rowsOf<QualityCell>(cells);
  const clock = sumsOf(quality, "sessions.clock", true);
  const [run] = rowsOf<{ day: string; rows: number }>(retention);
  let kept = 0;
  for (const row of rowsOf<Named>(quarantine)) kept += row.value;
  return {
    packets: {
      accepted: rowsOf<Named>(accepted)[0]?.value ?? 0,
      duplicate: counter("packets.duplicate"),
      quarantined: kept + counter("packets.quarantined"),
      counted: counter("packets.counted")
    },
    quarantine: reasons,
    dropped: {
      packets: sumsOf(quality, "dropped.packets", true).get("") ?? 0,
      records: sumsOf(quality, "dropped.records", false).get("") ?? 0
    },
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
    approximate: [...approximate]
  };
}

/**
 * @file `metrics.query` over a distribution (`dist.load`, `dist.length`, `dist.balance`; spec 04
 * "Four more stored metrics" §1): the bucket counts of the days whose `days.dist` is `full`,
 * summed per day, or over the whole range when `by` has no `"day"`, and read as `p50`, `p90` and
 * `count`. Bucket counts add up over days, versions and platforms; the percentile is the
 * geometric middle of the bucket that holds the rank, within a quarter of the value at 2 buckets
 * per doubling and within a half at 1. The days of the range left out are named in
 * `detail.folded`, the last counted day is `detail.through`. A row whose every bucket cell is of
 * a debug build is shown with `debug: true` (delta P1); any other row is judged by the sessions of
 * its bucket cells of real versions, and shows its total.
 */
import { edgeOf } from "../../../protocol";
import { rowsOf, whereOf } from "../sql";
import { debugKey, debugSql, missing, realSql, shown } from "../suppress";
import { type Group, groupsOf, ignoredOf } from "./cells";
import { dayStatements, daysOf, sampled } from "./days";
import type { MetricShape } from "./roles";
import type { MetricRow, MetricsAnswer, MetricsQuery } from "./types";

/** The buckets of the scale: `0..63` (N31). */
const bucketCount = 64;

/** One bucket of one group as the query returns it. */
type BucketCell = {
  day: string;
  bucket: number;
  count: number;
  sessions: number;
  /** The `sessions` of the stored cells of the bucket whose version is not a debug version. */
  real: number;
  /** 1 when every stored cell of the bucket has a debug version. */
  debug?: number;
  [group: `g${number}`]: string;
};

/**
 * The buckets of one row being summed; `debug` while every cell summed is of a debug build, `real`
 * the sessions of the cells of real versions.
 */
type Summed = {
  day: string;
  values: string[];
  counts: number[];
  total: number;
  sessions: number;
  real: number;
  debug: boolean;
};

/**
 * A percentile from summed bucket counts: the bucket that holds the rank (the nearest rank,
 * `ceil(percent * total / 100)`), then the geometric middle of its edges.
 *
 * @param counts - Count per bucket, index = bucket.
 * @param percent - The percentile, `50` for the median.
 * @param perDoubling - Buckets per doubling of the metric.
 * @returns The value; 0 when there is no count.
 * @example
 * percentile(loadCounts, 90, 2); // the 90th percentile of the time to the first screen, ms
 */
export function percentile(
  counts: readonly number[],
  percent: number,
  perDoubling: number
): number {
  let total = 0;
  for (const count of counts) total += count;
  const rank = Math.max(1, Math.ceil((percent * total) / 100));
  let seen = 0;
  for (const [bucket, count] of counts.entries()) {
    seen += count;
    if (seen >= rank)
      return Math.sqrt(edgeOf(bucket, perDoubling) * edgeOf(bucket + 1, perDoubling));
  }
  return 0;
}

/**
 * Empty counts of every bucket.
 *
 * @returns 64 zeros.
 * @example
 * const counts = emptyBuckets();
 */
export function emptyBuckets(): number[] {
  return Array.from({ length: bucketCount }, () => 0);
}

/**
 * Adds a bucket count; a bucket outside the scale is left out.
 *
 * @param counts - The counts.
 * @param bucket - The bucket.
 * @param count - Its count.
 * @example
 * addBucket(counts, 23, 4);
 */
export function addBucket(counts: number[], bucket: number, count: number): void {
  if (Number.isInteger(bucket) && bucket >= 0 && bucket < bucketCount) {
    counts[bucket] = (counts[bucket] ?? 0) + count;
  }
}

/**
 * The bucket counts of the range's counted days, per day and group.
 *
 * @param database - The game database.
 * @param query - The query.
 * @param shape - The distribution's shape.
 * @param groups - The groups.
 * @returns The statement.
 */
function bucketStatement(
  database: D1Database,
  query: MetricsQuery,
  shape: MetricShape,
  groups: readonly Group[]
): D1PreparedStatement {
  const where = whereOf(query.filters, ["version", "platform"], 4);
  const columns = groups.map((group, index) => `${group.column} AS g${index}, `).join("");
  const order = ["day", ...groups.map((_group, index) => `g${index}`), "bucket"].join(", ");
  return database
    .prepare(
      `SELECT day, ${columns}CAST(${shape.buckets?.column ?? "k1"} AS INTEGER) AS bucket,
         SUM(count) AS count, SUM(sessions) AS sessions, ${realSql("SUM")} AS real, ${debugSql()} AS debug
       FROM metrics WHERE metric = ?1 AND day >= ?2 AND day <= ?3
         AND day IN (SELECT day FROM days WHERE dist = 'full')${where.sql}
       GROUP BY ${order} ORDER BY ${order}`
    )
    .bind(query.metric, query.range.from, query.range.to, ...where.values);
}

/**
 * Sums the bucket cells into rows: one per day and group, or one per group with no `"day"`.
 *
 * @param cells - The bucket cells.
 * @param groups - The groups.
 * @param byDay - Whether `by` has `"day"`.
 * @returns The rows being summed, in the order of their key.
 */
function summed(cells: readonly BucketCell[], groups: readonly Group[], byDay: boolean): Summed[] {
  const rows = new Map<string, Summed>();
  for (const cell of cells) {
    const values = groups.map((_group, index) => cell[`g${index}`] ?? "");
    const key = [byDay ? cell.day : "", ...values].join("\u001F");
    const row = rows.get(key) ?? {
      day: cell.day,
      values,
      counts: emptyBuckets(),
      total: 0,
      sessions: 0,
      real: 0,
      debug: true
    };
    addBucket(row.counts, cell.bucket, cell.count);
    row.total += cell.count;
    row.sessions += cell.sessions;
    row.real += cell.real;
    row.debug &&= cell.debug === 1;
    rows.set(key, row);
  }
  return [...rows.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}

/**
 * One answer row: `day` when grouped by it, the groups, `p50`, `p90`, `count`, `sessions`, no
 * player value (a distribution is over sessions) and, on a debug row, `debug: true`.
 *
 * @param row - The summed row.
 * @param groups - The groups.
 * @param byDay - Whether `by` has `"day"`.
 * @param perDoubling - Buckets per doubling.
 * @returns The row.
 */
function rowOf(
  row: Summed,
  groups: readonly Group[],
  byDay: boolean,
  perDoubling: number
): MetricRow {
  const out: MetricRow = byDay ? { day: row.day } : {};
  for (const [index, group] of groups.entries()) out[group.name] = row.values[index] ?? "";
  const given = (value: number) => shown(value, { debug: row.debug, real: row.real });
  return {
    ...out,
    p50: given(percentile(row.counts, 50, perDoubling)),
    p90: given(percentile(row.counts, 90, perDoubling)),
    count: given(row.total),
    sessions: given(row.sessions),
    ...missing("filter"),
    ...debugKey(row.debug)
  };
}

/**
 * Answers `metrics.query` for a distribution, in one `batch()`.
 *
 * @param database - The game database.
 * @param query - A checked query of a `dist.*` metric.
 * @param shape - Its shape.
 * @returns The answer.
 * @example
 * await queryDistribution(database, { project, metric: "dist.load", range }, shapeOf("dist.load"));
 */
export async function queryDistribution(
  database: D1Database,
  query: MetricsQuery,
  shape: MetricShape
): Promise<MetricsAnswer> {
  const groups = groupsOf(shape, query.by);
  const byDay = query.by?.includes("day") ?? false;
  const [cells, days, through] = await database.batch([
    bucketStatement(database, query, shape, groups),
    ...dayStatements(database, query.range, "dist")
  ]);
  const known = daysOf(days, through);
  const perDoubling = shape.buckets?.perDoubling ?? 1;
  return {
    metric: query.metric,
    estimated: sampled(known.days),
    detail: {
      through: known.through,
      folded: known.days.filter(day => day.dist !== "full").map(day => day.day),
      missing: []
    },
    ignored: ignoredOf(query.filters, ["country", "installWeek"]),
    rows: summed(rowsOf<BucketCell>(cells), groups, byDay).map(row =>
      rowOf(row, groups, byDay, perDoubling)
    )
  };
}

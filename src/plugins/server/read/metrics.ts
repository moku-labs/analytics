/**
 * @file The `metrics` group of the read API (build stage 4): one metric over a range from `metrics`
 * or `metrics_detail`, the player values of `metric_players`, the funnel of `funnel_players`, and
 * percentiles from the summed buckets of the `dist.*` cells.
 */
import type { ReadMetricsApi, ServerContext } from "../types";

/**
 * A percentile from summed bucket counts: the bucket that holds the rank, then the geometric middle
 * of its edges. Within a quarter of the value at 2 buckets per doubling, within a half at 1.
 *
 * @param _counts - Count per bucket, index = bucket.
 * @param _share - The rank as a share, `0.5` for the median.
 * @param _perDoubling - Buckets per doubling of the metric.
 * @throws {Error} Always, until build stage 4.
 * @example
 * percentile(loadCounts, 0.9, 2); // the 90th percentile of the time to the first screen, ms
 */
export function percentile(
  _counts: readonly number[],
  _share: number,
  _perDoubling: number
): number {
  throw new Error("not implemented");
}

/**
 * Builds the `metrics` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 4.
 */
export function createReadMetricsApi(_ctx: ServerContext): ReadMetricsApi {
  throw new Error("not implemented");
}

/**
 * @file The statements of the scheduled runs (build stage 4): the hourly upsert of `metrics`,
 * `issue_raw` and `issue_days` from `packets, json_each(…)` between the watermark and the top id,
 * the new watermark and `days.metrics_rows`, all in one transaction.
 */

/**
 * The id window of one hourly run.
 *
 * @example
 * const window: IdWindow = { after: 41_200, through: 42_400, day: "2026-12-05" };
 */
export type IdWindow = {
  /** The watermark: ids above it are new. */
  after: number;
  /** The last id the run takes. */
  through: number;
  /** Today, UTC. */
  day: string;
};

/**
 * The statements of one hourly run of one game, in batch order.
 *
 * @param _database - The game database.
 * @param _window - The id window.
 * @throws {Error} Always, until build stage 4.
 * @example
 * await database.batch(hourlyStatements(database, { after: 41_200, through: 42_400, day: "2026-12-05" }));
 */
export function hourlyStatements(_database: D1Database, _window: IdWindow): D1PreparedStatement[] {
  throw new Error("not implemented");
}

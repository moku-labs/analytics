/**
 * @file The `metrics` group of the read API (build stage 4): one metric over a range, read from
 * the tables the scheduled runs fill and never from raw packets. Each metric is read the way
 * `read/roles.ts` names: its cells (`cells.ts`), its summed buckets (`dist.ts`) or its install
 * weeks (`cohort.ts`).
 */

import type { Schema } from "../../../protocol";
import { dayOf } from "../calendar";
import type { MetricsAnswer, MetricsQuery } from "../types";
import { queryCells } from "./cells";
import { queryCohort, queryRetention } from "./cohort";
import { queryDistribution } from "./dist";
import { shapeOf } from "./roles";

/**
 * Answers one checked `metrics.query` from the game database.
 *
 * @param database - The game database.
 * @param query - The query, checked by `isMetricsQuery`.
 * @param now - Server time, ms; its day is "today".
 * @param schemas - The project's schemas, for the number fields of a `game.<name>` event.
 * @returns The answer.
 * @example
 * await queryMetric(database, { project: "mm7k2", metric: "economy.spend", range }, Date.now());
 */
export function queryMetric(
  database: D1Database,
  query: MetricsQuery,
  now: number,
  schemas: readonly Schema[] = []
): Promise<MetricsAnswer> {
  const shape = shapeOf(query.metric);
  if (shape.kind === "dist") return queryDistribution(database, query, shape);
  if (shape.kind === "cohort") return queryCohort(database, query);
  if (shape.kind === "retention") return queryRetention(database, query);
  return queryCells(database, query, shape, { today: dayOf(now), schemas });
}

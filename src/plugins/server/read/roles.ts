/**
 * @file The role table of the read API (contract 03 "Actor, roles, audit", as changed by 08 and
 * 09), and the metric table of `metrics.query` (contract 03 "Metrics", 08, 09; contract 10 §12 is
 * generated from it): per metric the names of its group keys `k1`, `k2`, the values a row returns
 * and whether a row can carry a player value. A call the role may not make answers `403`
 * `forbidden` and is itself audited.
 */
import type { Role } from "../types";

/**
 * A method of the read API, by its group and name, as the audit log names it.
 *
 * @example
 * const method: ReadMethod = "records.search";
 */
export type ReadMethod =
  | "projects.list"
  | "projects.get"
  | "projects.setControl"
  | "projects.setBudget"
  | "projects.setRetention"
  | "projects.rotateKey"
  | "projects.retireKey"
  | "projects.registerSchema"
  | "projects.run"
  | "metrics.query"
  | "sessions.health"
  | "quality.summary"
  | "quality.quarantine"
  | "issues.list"
  | "issues.get"
  | "issues.setStatus"
  | "records.search"
  | "records.session"
  | "records.get"
  | "players.unique"
  | "players.get"
  | "players.export"
  | "players.history"
  | "players.delete"
  | "audit.list";

const everyone: readonly Role[] = Object.freeze(["admin", "dev", "read"]);
const makers: readonly Role[] = Object.freeze(["admin", "dev"]);
const admins: readonly Role[] = Object.freeze(["admin"]);

/**
 * The roles each read method allows.
 *
 * @example
 * roleTable["records.search"].includes("read"); // false
 */
export const roleTable: Readonly<Record<ReadMethod, readonly Role[]>> = Object.freeze({
  "projects.list": everyone,
  "projects.get": everyone,
  "projects.setControl": makers,
  "projects.setBudget": admins,
  "projects.setRetention": admins,
  "projects.rotateKey": admins,
  "projects.retireKey": admins,
  "projects.registerSchema": admins,
  "projects.run": admins,
  "metrics.query": everyone,
  "sessions.health": everyone,
  "quality.summary": everyone,
  "quality.quarantine": makers,
  "issues.list": everyone,
  "issues.get": everyone,
  "issues.setStatus": makers,
  "records.search": makers,
  "records.session": makers,
  "records.get": makers,
  "players.unique": everyone,
  "players.get": makers,
  "players.export": admins,
  "players.history": admins,
  "players.delete": admins,
  "audit.list": admins
});

/**
 * Whether a role may call a method. `"none"`, or any text that is not a role, may call nothing.
 *
 * @param role - The actor's role.
 * @param method - The method.
 * @returns Whether the table allows it.
 * @example
 * mayCall("dev", "players.delete"); // false
 */
export function mayCall(role: Role | "none", method: ReadMethod): boolean {
  return roleTable[method].some(allowed => allowed === role);
}

/**
 * A value key of a `metrics.query` row.
 *
 * @example
 * const key: ValueKey = "perPlayer";
 */
export type ValueKey =
  | "count"
  | "sum"
  | "sums"
  | "seconds"
  | "perPlayer"
  | "p50"
  | "p90"
  | "cohort"
  | "returned"
  | "players";

/**
 * How a metric is read: from the cells of `metrics` (or `metrics_detail`), from the summed buckets
 * of a distribution, from the funnel of `funnel_players`, or as a retention cohort.
 *
 * @example
 * const kind: MetricKind = "dist";
 */
export type MetricKind = "cells" | "dist" | "cohort" | "retention";

/**
 * What `metrics.query` knows of one metric.
 *
 * @example
 * const shape: MetricShape = { kind: "cells", keys: ["currency", "where"], columns: ["k1", "k2"], values: ["count", "sum"], players: true, detail: true };
 */
export type MetricShape = {
  /** How it is read. */
  kind: MetricKind;
  /** The names of its group keys, in the order of `k1`, `k2`. */
  keys: readonly string[];
  /** The SQL of each key over the stored row. */
  columns: readonly string[];
  /** The values a row returns besides `sessions`, `players` and `playersWhy`. */
  values: readonly ValueKey[];
  /** Whether a row can carry a player value (`metric_players` or the funnel). */
  players: boolean;
  /** Whether `country` and `installWeek` apply (the cells are in `metrics_detail`). */
  detail: boolean;
  /** `dist.*`: buckets per doubling and the column that holds the bucket. */
  buckets?: { perDoubling: number; column: string };
};

/** The SQL of the step and the event of a `progress.steps` cell, whose `k2` is `step:event`. */
const stepColumns = Object.freeze([
  "k1",
  "substr(k2, 1, instr(k2, ':') - 1)",
  "substr(k2, instr(k2, ':') + 1)"
]);

/**
 * A metric read from its cells.
 *
 * @param keys - The names of `k1`, `k2`.
 * @param values - The values of a row.
 * @param players - Whether a row can carry a player value.
 * @returns The shape.
 */
function cells(keys: readonly string[], values: readonly ValueKey[], players = true): MetricShape {
  const columns = ["k1", "k2"].slice(0, keys.length);
  return { kind: "cells", keys, columns, values, players, detail: true };
}

/**
 * A distribution: `p50`, `p90` and `count` from its buckets, never in `metrics_detail`.
 *
 * @param perDoubling - Buckets per doubling (N31, N32).
 * @param currency - Whether `k1` is the currency and `k2` the bucket.
 * @returns The shape.
 */
function distribution(perDoubling: number, currency: boolean): MetricShape {
  return {
    kind: "dist",
    keys: currency ? ["currency"] : [],
    columns: currency ? ["k1"] : [],
    values: ["p50", "p90", "count"],
    players: false,
    detail: false,
    buckets: { perDoubling, column: currency ? "k2" : "k1" }
  };
}

const players = cells([], ["count"], false);
const economy = cells(["currency", "where"], ["count", "sum"]);
const offer = cells(["offer", "where"], ["count"]);
const purchase = cells(["product", "reason"], ["count"]);
const purchaseOffer = cells(["offer", "product"], ["count"]);
const perf = cells(["k1", "k2"], ["count", "sum"]);

/**
 * The metrics `metrics.query` names better than `k1`, `k2`, or reads in their own way.
 *
 * @example
 * metricTable["economy.spend"]?.keys; // ["currency", "where"]
 */
export const metricTable: Readonly<Record<string, MetricShape>> = Object.freeze({
  "players.active": players,
  "players.new": players,
  "players.crashed": players,
  "players.payers": players,
  "players.retention": {
    kind: "retention",
    keys: ["installWeek", "dayN"],
    columns: ["install_week", "k1"],
    values: ["cohort", "returned"],
    players: false,
    detail: true
  },
  "sessions.count": cells([], ["count", "perPlayer"]),
  "sessions.length": cells([], ["seconds"]),
  "progress.steps": { ...cells(["track", "step", "event"], ["count"]), columns: stepColumns },
  "progress.cohort": {
    kind: "cohort",
    keys: ["installWeek", "track", "step", "event"],
    columns: [],
    values: ["players"],
    players: true,
    detail: false
  },
  "economy.earn": economy,
  "economy.spend": economy,
  "economy.blocked": economy,
  "offer.shown": offer,
  "offer.opened": offer,
  "offer.closed": offer,
  "purchase.started": purchase,
  "purchase.done": purchase,
  "purchase.failed": purchase,
  "purchase.cancelled": purchase,
  "purchase.startedOffer": purchaseOffer,
  "purchase.doneOffer": purchaseOffer,
  "purchase.failedOffer": purchaseOffer,
  "purchase.cancelledOffer": purchaseOffer,
  "dist.load": distribution(2, false),
  "dist.length": distribution(2, false),
  "dist.balance": distribution(1, true),
  "perf.fps": perf,
  "perf.slowShare": perf,
  "perf.textureMb": perf,
  "perf.slowScreen": cells(["k1"], ["count", "sum"])
});

/** A free event of the schema: `game.<name>`, not its `game.<name>#<field>` cells. */
const gameEvent = /^game\.[^#]+$/;

/** Families whose cells get no players per cell (spec 04): player cells, packet counters, losses. */
const withoutPlayers = /^(?:players|packets|dropped|dist)\./;

/**
 * The shape of a stored metric: its row of the table, else `k1`, `k2` with `count` and `sum`.
 *
 * @param metric - The metric name.
 * @returns The shape.
 * @example
 * shapeOf("sessions.byDevice").keys; // ["k1", "k2"]
 */
export function shapeOf(metric: string): MetricShape {
  if (Object.hasOwn(metricTable, metric)) return metricTable[metric] ?? perf;
  if (gameEvent.test(metric)) return cells(["k1", "k2"], ["count", "sums"]);
  return cells(["k1", "k2"], ["count", "sum"], !withoutPlayers.test(metric));
}

/**
 * The group names `by` accepts for a metric. `day` is always accepted; for every metric but a
 * distribution it changes nothing, since every row has `day`.
 *
 * @param shape - The metric's shape.
 * @returns The names.
 * @example
 * byKeysOf(shapeOf("dist.load")); // ["day", "version", "platform"]
 */
export function byKeysOf(shape: MetricShape): string[] {
  if (shape.kind === "cohort") return ["day", ...shape.keys];
  const place = shape.detail && shape.kind === "cells" ? ["country", "installWeek"] : [];
  return ["day", "version", "platform", ...place, ...shape.keys];
}

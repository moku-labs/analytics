/**
 * @file The budget module (build stage 2): pure functions for the day's budget step, the `control`
 * an answer carries, and the metric rows a run may still write (contract 02 "Budget steps").
 */
import type { Control } from "../../../protocol";
import { hoursToMidnight } from "../ingest/answer";
import type { BudgetStep, DayRow, ProjectControl, ProjectLimits } from "../types";

/**
 * The shares of the day's budget where the step changes, in tenths: sampling from 70 %, errors
 * only from 90 %, closed at 100 % (§15). Whole tenths keep the comparisons free of float error.
 *
 * @example
 * if (used * 10 >= budget * budgetTenths.closed) return "closed";
 */
export const budgetTenths = Object.freeze({
  /** From here `sample` is 2 or 5. */
  sampled: 7,
  /** From here only errors and session ends are taken. */
  errorsOnly: 9,
  /** From here nothing is stored until the next UTC midnight. */
  closed: 10
});

/**
 * The record names and families still taken at the `errors-only` step (contract 02).
 *
 * @example
 * controlOf(project, "errors-only", now).only; // ["error", "session.end"]
 */
export const errorsOnly: readonly string[] = Object.freeze(["error", "session.end"]);

/**
 * The step for today's count: between 70 % and 90 % the smaller of 2 and 5 for which
 * `used + (used / dayFraction - used) / sample <= 0.9 * budget`, else 5.
 *
 * @param used - Packets accepted today.
 * @param budget - Packets a day.
 * @param dayFraction - The share of the UTC day gone, above 0.
 * @returns The step in force.
 * @example
 * stepOf(13_980, 20_000, 0.5); // "full": 69.9 % of the budget
 */
export function stepOf(used: number, budget: number, dayFraction: number): BudgetStep {
  const tenths = used * 10;
  if (tenths >= budget * budgetTenths.closed) return "closed";
  if (tenths >= budget * budgetTenths.errorsOnly) return "errors-only";
  if (tenths < budget * budgetTenths.sampled) return "full";
  const rest = used / dayFraction - used;
  return (used + rest / 2) * 10 <= budget * budgetTenths.errorsOnly ? "sample-2" : "sample-5";
}

/** What each step changes in the project's own control. */
const overlays: Readonly<Record<BudgetStep, (control: Control, now: number) => Control>> = {
  full: control => control,
  "sample-2": control => ({ ...control, sample: Math.max(control.sample, 2) }),
  "sample-5": control => ({ ...control, sample: Math.max(control.sample, 5) }),
  "errors-only": control => ({ ...control, only: [...errorsOnly] }),
  closed: (control, now) => ({ ...control, quietHours: hoursToMidnight(now) })
};

/**
 * The `control` of an answer: the project's own settings overlaid by the step. `errors-only` sets
 * `only: ["error", "session.end"]`; `closed` sets `quietHours` to the next 00:00 UTC. The project's
 * `collect: false`, its `off` and a sample above the step's survive every step.
 *
 * @param project - The project's collection settings.
 * @param step - Today's step.
 * @param now - The moment, ms since the epoch.
 * @returns The control of contract 02.
 * @example
 * controlOf({ collect: true, sample: 1, off: [] }, "full", now); // { collect: true, sample: 1, only: null, off: [], quietHours: 0 }
 */
export function controlOf(project: ProjectControl, step: BudgetStep, now: number): Control {
  const base: Control = {
    collect: project.collect,
    sample: project.sample,
    // oxlint-disable-next-line unicorn/no-null -- the protocol type `Control.only` is `string[] | null`
    only: null,
    off: [...project.off],
    quietHours: 0
  };
  return overlays[step](base, now);
}

/**
 * How many metric rows a run may still write today.
 *
 * @param day - Today's `days` row, or only its `metricsRows`.
 * @param limits - The project's limits.
 * @returns The rows left, at least 0.
 * @example
 * allowance({ metricsRows: 19_000 }, limits); // 1000 with metricsRows 20 000
 */
export function allowance(day: Pick<DayRow, "metricsRows">, limits: ProjectLimits): number {
  return Math.max(0, limits.metricsRows - day.metricsRows);
}

/**
 * The metric rows each part of a nightly run would write at most, estimated from one read.
 *
 * @example
 * const needs: RunNeeds = { hourly: 4000, folded: 3000, detail: 9000, dist: 700, players: 30_000, funnel: 120 };
 */
export type RunNeeds = {
  /** Rows kept back for the rest of today's hourly runs and the day's own cells. */
  hourly: number;
  /** The day's detail folded (country and install week `''`). */
  folded: number;
  /** The day's detail whole. */
  detail: number;
  /** The `dist.*` cells of the day. */
  dist: number;
  /** The `metric_players` rows of the day, all chunks. */
  players: number;
  /** The `funnel_players` rows, the scratch rows included. */
  funnel: number;
};

/**
 * What a nightly run does within its allowance.
 *
 * @example
 * const plan: RunPlan = { detail: "full", dist: true, players: false, funnel: false };
 */
export type RunPlan = {
  /** Write the detail whole, folded, or not at all. */
  detail: "full" | "folded" | "none";
  /** Count the distributions. */
  dist: boolean;
  /** Count the player cells. */
  players: boolean;
  /** Count the funnel; it goes with the player cells. */
  funnel: boolean;
};

/**
 * The order of stepping down when the metric rows are short (owner decision O2, proposed): the
 * player cells and the funnel go first, then the distributions, then the detail folds, then the
 * hourly run stops (it stops by itself at an allowance of 0). The rows of today's hourly runs are
 * kept back before anything else. One function, so a different answer changes one place.
 *
 * @param rowsLeft - The metric rows the day still allows.
 * @param needs - The rows each part would write at most.
 * @returns What the night does.
 * @example
 * stepDown(100, { hourly: 28, folded: 22, detail: 28, dist: 13, players: 48, funnel: 0 }); // { detail: "full", dist: true, players: false, funnel: false }
 */
export function stepDown(rowsLeft: number, needs: RunNeeds): RunPlan {
  const none: RunPlan = { detail: "none", dist: false, players: false, funnel: false };
  const left = rowsLeft - needs.hourly;
  if (rowsLeft <= 0 || left < needs.folded) return none;
  if (left < needs.detail) return { ...none, detail: "folded" };
  const afterDetail = left - needs.detail;
  if (afterDetail < needs.dist) return { ...none, detail: "full" };
  const players = afterDetail - needs.dist >= needs.players + needs.funnel;
  return { detail: "full", dist: true, players, funnel: players };
}

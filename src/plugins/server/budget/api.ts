/**
 * @file The budget module (build stage 2): pure functions for the day's budget step, the `control`
 * an answer carries, and the metric rows a run may still write (contract 02 "Budget steps").
 */
import type { Control } from "../../../protocol";
import type { BudgetStep, DayRow, ProjectControl, ProjectLimits } from "../types";

/**
 * The shares of the day's budget where the step changes: sampling from 70 %, errors only from
 * 90 %, closed at 100 % (§15).
 *
 * @example
 * if (used >= budgetShares.closed * budget) return "closed";
 */
export const budgetShares = Object.freeze({
  /** From here `sample` is 2 or 5. */
  sampled: 0.7,
  /** From here only errors and session ends are taken. */
  errorsOnly: 0.9,
  /** From here nothing is stored until the next UTC midnight. */
  closed: 1
});

/**
 * The step for today's count: between 70 % and 90 % the smaller of 2 and 5 for which
 * `used + (used / dayFraction - used) / sample <= 0.9 * budget`, else 5.
 *
 * @param _used - Packets accepted today.
 * @param _budget - Packets a day.
 * @param _dayFraction - The share of the UTC day gone, above 0.
 * @throws {Error} Always, until build stage 2.
 * @example
 * stepOf(13_980, 20_000, 0.5); // "full": 69.9 % of the budget
 */
export function stepOf(_used: number, _budget: number, _dayFraction: number): BudgetStep {
  throw new Error("not implemented");
}

/**
 * The `control` of an answer: the project's own settings overlaid by the step. `errors-only` sets
 * `only: ["error", "session.end"]`; `closed` sets `quietHours` to the next 00:00 UTC. The project's
 * `collect: false` survives every step.
 *
 * @param _project - The project's collection settings.
 * @param _step - Today's step.
 * @param _now - The moment, ms since the epoch.
 * @throws {Error} Always, until build stage 2.
 * @example
 * controlOf({ collect: true, sample: 1, off: [] }, "full", now); // { collect: true, sample: 1, only: null, off: [], quietHours: 0 }
 */
export function controlOf(_project: ProjectControl, _step: BudgetStep, _now: number): Control {
  throw new Error("not implemented");
}

/**
 * How many metric rows a run may still write today.
 *
 * @param _day - Today's `days` row.
 * @param _limits - The project's limits.
 * @throws {Error} Always, until build stage 2.
 * @example
 * allowance({ day: "2026-12-05", firstId: 1, metricsRows: 19_000, detail: "none", raw: "2026-11-06", estimated: false }, limits); // 1000 with metricsRows 20 000
 */
export function allowance(_day: DayRow, _limits: ProjectLimits): number {
  throw new Error("not implemented");
}

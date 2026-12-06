/**
 * @file game plugin — UTC days and months of a wall-clock moment. A moment the calendar cannot show
 * (a clock seam that answers junk) gives `""`, never a throw.
 */

/** One day in milliseconds. */
export const dayMs = 86_400_000;

/** One second in milliseconds. */
export const secondMs = 1000;

/** One hour in milliseconds. */
export const hourMs = 3_600_000;

/** Seconds in the background after which a session is over: the default of `sessions.backgroundSeconds`. */
export const defaultBackgroundSeconds = 30;

/**
 * The UTC day of a moment, `YYYY-MM-DD`.
 *
 * @param ms - Milliseconds since the epoch.
 * @returns The day, or `""`.
 */
export function dayOf(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/**
 * The UTC month of a moment, `YYYY-MM`.
 *
 * @param ms - Milliseconds since the epoch.
 * @returns The month, or `""`.
 */
export function monthOf(ms: number): string {
  return dayOf(ms).slice(0, 7);
}

/**
 * The month count of a `YYYY-MM`; `NaN` when it is not a month.
 *
 * @param month - The month.
 * @returns Months since year 0.
 */
function index(month: string): number {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : Number.NaN;
}

/**
 * Whole months from one `YYYY-MM` to another; `NaN` when either is not a month.
 *
 * @param from - The earlier month.
 * @param to - The later month.
 * @returns The months between them.
 */
export function monthsBetween(from: string, to: string): number {
  return index(to) - index(from);
}

/**
 * Whole days from one `YYYY-MM-DD` to another; `NaN` when either is not a day.
 *
 * @param from - The earlier day.
 * @param to - The later day.
 * @returns The days between them.
 */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / dayMs);
}

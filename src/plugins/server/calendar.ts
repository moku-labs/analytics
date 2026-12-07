/**
 * @file The server's calendar: UTC days `YYYY-MM-DD`, months `YYYY-MM` and ISO weeks `YYYY-Www`,
 * from the server clock. Pure functions; text in, text out.
 */

/**
 * Milliseconds of one UTC day: the step of the calendar and of the runs that rotate once a day.
 *
 * @example
 * const before = now - row.retention.auditDays * dayMs; // the audit rows older than auditDays
 */
export const dayMs = 86_400_000;

/**
 * The UTC day of a moment.
 *
 * @param now - The moment, ms since the epoch.
 * @returns The day, `YYYY-MM-DD`.
 * @example
 * dayOf(Date.UTC(2026, 11, 5, 18)); // "2026-12-05"
 */
export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * The share of the UTC day gone at a moment, from 0 to below 1.
 *
 * @param now - The moment, ms since the epoch.
 * @returns The share.
 * @example
 * dayFraction(Date.UTC(2026, 11, 5, 18)); // 0.75
 */
export function dayFraction(now: number): number {
  return (now % dayMs) / dayMs;
}

/**
 * A day moved by whole days.
 *
 * @param day - The day, `YYYY-MM-DD`.
 * @param days - Days to add; negative goes back.
 * @returns The day.
 * @example
 * addDays("2026-03-01", -1); // "2026-02-28"
 */
export function addDays(day: string, days: number): string {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + days * dayMs);
}

/**
 * A month moved by whole months.
 *
 * @param month - The month, `YYYY-MM`.
 * @param months - Months to add; negative goes back.
 * @returns The month.
 * @example
 * addMonths("2026-12", -13); // "2025-11"
 */
export function addMonths(month: string, months: number): string {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + months, 1)).toISOString().slice(0, 7);
}

/**
 * The ISO 8601 week of a day: the week runs Monday to Sunday and belongs to the year of its
 * Thursday.
 *
 * @param day - The day, `YYYY-MM-DD`.
 * @returns The week, `YYYY-Www`.
 * @example
 * isoWeek("2027-01-03"); // "2026-W53"
 */
export function isoWeek(day: string): string {
  const date = Date.parse(`${day}T00:00:00Z`);
  const weekday = (new Date(date).getUTCDay() + 6) % 7;
  const thursday = new Date(date + (3 - weekday) * dayMs);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * dayMs)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

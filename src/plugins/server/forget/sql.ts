/**
 * @file The numbers and the shared SQL of a deletion asked by a game (delta spec A, N40 to N48):
 * the day's request cap, the 33 days a statement reads `player_days` on, the counters of A4 and the
 * gate every deleting statement of a step carries.
 */
import { addDays } from "../calendar";
import { playerDaysKept, playersBudgetShare } from "../retention/api";

/**
 * The largest body of a forget request, in bytes (N42).
 *
 * @example
 * await readCapped(request, forgetBodyBytes); // undefined over 256 bytes: answer 413
 */
export const forgetBodyBytes = 256;

/**
 * The share of a tenth of the budget that the day's requests may take (D24): a third.
 *
 * @example
 * const cap = Math.max(1, Math.floor(tenth / requestsShare));
 */
export const requestsShare = 3;

/**
 * Days after which a request is not held by the row allowance (N43); the read allowance stays.
 *
 * @example
 * const old = addDays(today, -overdueDays); // a forget row of this day or older is overdue
 */
export const overdueDays = 7;

/**
 * The `counters` name of the requests taken today (delta spec A4): the only counter that gates
 * intake.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + requestsName + "'";
 */
export const requestsName = "deletes.requests";

/**
 * The `counters` name of the rows read by forget steps today, held under `limits.forgetRead`.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + readName + "'";
 */
export const readName = "deletes.read";

/**
 * A tenth of the project's budget (N27): the rows a day's delete work may write.
 *
 * @param budget - Packets a day.
 * @returns The rows.
 * @example
 * tenthOf(20_000); // 2000
 */
export function tenthOf(budget: number): number {
  return Math.floor(budget / playersBudgetShare);
}

/**
 * The requests a project takes a day: a third of a tenth of its budget, at least 1 (D24).
 *
 * @param budget - Packets a day.
 * @returns The cap of `deletes.requests`.
 * @example
 * requestCap(20_000); // 666
 * requestCap(20); // 1
 */
export function requestCap(budget: number): number {
  return Math.max(1, Math.floor(tenthOf(budget) / requestsShare));
}

/**
 * The days a statement reads `player_days` on: the 32 days kept (today included) and the day after
 * the clock's day, since a packet can be stored one day ahead of the clock (delta spec A3).
 *
 * @param today - Server UTC day.
 * @returns 33 days, oldest first.
 * @example
 * keptDays("2026-12-05"); // ["2026-11-04", …, "2026-12-05", "2026-12-06"]
 */
export function keptDays(today: string): string[] {
  return Array.from({ length: playerDaysKept + 1 }, (_, index) =>
    addDays(today, index + 1 - playerDaysKept)
  );
}

/**
 * Numbered placeholders `?from`, `?from+1`, … for a list of values.
 *
 * @param from - The number of the first placeholder.
 * @param count - How many.
 * @returns The placeholders joined by commas.
 * @example
 * placeholders(4, 3); // "?4, ?5, ?6"
 */
export function placeholders(from: number, count: number): string {
  return Array.from({ length: count }, (_, index) => `?${from + index}`).join(", ");
}

/**
 * The gate of every statement of a step that changes something: the cursor row still holds the
 * value the step read. A walker whose view is stale changes nothing. Bind the value read.
 *
 * @example
 * database.prepare(`DELETE FROM players WHERE player IN (…) AND ${cursorGate}`).bind(...ids, was);
 */
export const cursorGate = "EXISTS (SELECT 1 FROM cursors WHERE name = 'forget' AND value = ?)";

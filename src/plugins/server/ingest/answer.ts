/**
 * @file The answers of the game endpoints (contract 02 "Answer"): JSON with the CORS header every
 * answer carries, and the quiet hours to the next UTC midnight. Nothing the game sent is echoed.
 */

/**
 * The header every answer to a game carries: the game's page is always cross-origin.
 *
 * @example
 * new Response(body, { headers: { ...corsHeaders, "content-type": "application/json" } });
 */
export const corsHeaders: Readonly<Record<string, string>> = Object.freeze({
  "access-control-allow-origin": "*"
});

/**
 * Builds a JSON answer with the CORS header.
 *
 * @param _status - The HTTP status.
 * @param _body - The body, serialised as JSON.
 * @param _headers - More headers, such as `retry-after`.
 * @throws {Error} Always, until build stage 2.
 * @example
 * answerJson(404, { error: "unknown-project" });
 */
export function answerJson(
  _status: number,
  _body: unknown,
  _headers?: Record<string, string>
): Response {
  throw new Error("not implemented");
}

/**
 * Whole hours from a moment to the next 00:00 UTC, at least 1: the `quietHours` of a closed budget.
 *
 * @param _now - The moment, ms since the epoch.
 * @throws {Error} Always, until build stage 2.
 * @example
 * hoursToMidnight(Date.UTC(2026, 11, 5, 21, 30)); // 3
 */
export function hoursToMidnight(_now: number): number {
  throw new Error("not implemented");
}

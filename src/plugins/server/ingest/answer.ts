/**
 * @file The answers of the game endpoints (contract 02 "Answer"): JSON with the CORS header every
 * answer carries, and the quiet hours to the next UTC midnight. Nothing the game sent is echoed.
 */

const hourMs = 3_600_000;
const dayMs = 86_400_000;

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
 * @param status - The HTTP status.
 * @param body - The body, serialised as JSON.
 * @param headers - More headers, such as `retry-after`.
 * @returns The answer.
 * @example
 * answerJson(404, { error: "unknown-project" });
 */
export function answerJson(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return Response.json(body, { status, headers: { ...corsHeaders, ...headers } });
}

/**
 * Whole hours from a moment to the next 00:00 UTC, at least 1: the `quietHours` of a closed budget.
 *
 * @param now - The moment, ms since the epoch.
 * @returns The hours.
 * @example
 * hoursToMidnight(Date.UTC(2026, 11, 5, 21, 30)); // 3
 */
export function hoursToMidnight(now: number): number {
  const midnight = (Math.floor(now / dayMs) + 1) * dayMs;
  return Math.max(1, Math.ceil((midnight - now) / hourMs));
}

/**
 * The project id of a game endpoint's URL: the path segment after the endpoint's name, so
 * `/v1/ingest/mm7k2` gives `mm7k2`. Anything else gives `""`, which no config holds.
 *
 * @param url - The request URL.
 * @param endpoint - The endpoint's name, `ingest` or `time`.
 * @returns The project id, or `""`.
 * @example
 * projectOf(new URL("https://analytics.kitto.studio/v1/time/mm7k2?nonce=n"), "time"); // "mm7k2"
 */
export function projectOf(url: URL, endpoint: string): string {
  const parts = url.pathname.split("/");
  const index = parts.indexOf(endpoint);
  if (index === -1 || index !== parts.length - 2) return "";
  return parts.at(-1) ?? "";
}

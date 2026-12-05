/**
 * @file game plugin — one request to the ingest endpoint and the reading of its status code by
 * contract 02: `POST {endpoint}/v1/ingest/{project}?sig=…`, `content-type: text/plain;charset=UTF-8`,
 * no custom header, an `AbortController` at `requestMs`.
 */
import type { GameContext } from "../types";

/**
 * What the transport does with a packet after an answer: `accepted` (drop it, store `control`,
 * `day` and `time`), `lost` (drop it, counted), `missing` (`404`: drop it and pause a day), `quiet`
 * (`429`: keep it and obey `quietHours`), `retry` (keep it and stop until the next start).
 */
export type SendOutcome = "accepted" | "lost" | "missing" | "quiet" | "retry";

/**
 * The URL of one ingest request.
 *
 * @param _endpoint - The analytics server.
 * @param _project - The project id.
 * @param _sig - The signature of the body.
 * @throws {Error} Always, until build stage 3.
 * @example
 * ingestUrl("https://analytics.kitto.studio", "mm", "c2ln"); // "https://analytics.kitto.studio/v1/ingest/mm?sig=c2ln"
 */
export function ingestUrl(_endpoint: string, _project: string, _sig: string): string {
  throw new Error("not implemented");
}

/**
 * The outcome of a status code: `200` accepted; `400`, `401`, `413` lost; `404` missing; `429`
 * quiet; anything else retry.
 *
 * @param _status - The HTTP status, or `0` for a timeout or a network error.
 * @throws {Error} Always, until build stage 3.
 * @example
 * outcomeOf(413); // "lost"
 */
export function outcomeOf(_status: number): SendOutcome {
  throw new Error("not implemented");
}

/**
 * Posts one body through `seams.fetch` with the time limit; resolves the status and the text, or
 * `undefined` on a timeout or a network error. Never rejects.
 *
 * @param _ctx - The plugin context.
 * @param _url - The request URL.
 * @param _body - The exact body text.
 * @throws {Error} Always, until build stage 3.
 */
export function post(
  _ctx: GameContext,
  _url: string,
  _body: string
): Promise<{ status: number; text: string } | undefined> {
  throw new Error("not implemented");
}

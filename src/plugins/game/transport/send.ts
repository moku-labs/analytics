/**
 * @file game plugin — one request to the ingest endpoint and the reading of its answer by contract
 * 02: `POST {endpoint}/v1/ingest/{project}?sig=…`, `content-type: text/plain;charset=UTF-8` (set by
 * the fetch seam), no custom header, an `AbortController` at `requestMs`.
 */
import type { Control } from "../../../protocol";
import type { GuardApi } from "../guard/api";
import { isObject } from "../store";
import type { Scope } from "../types";

/**
 * What the transport does with a packet after an answer: `accepted` (drop it, store `control`,
 * `day` and `time`), `lost` (drop it, counted), `missing` (`404`: drop it and pause a day), `quiet`
 * (`429`: keep it and obey `quietHours`), `retry` (keep it and stop until the next start).
 */
export type SendOutcome = "accepted" | "lost" | "missing" | "quiet" | "retry";

/**
 * The URL of one ingest request.
 *
 * @param endpoint - The analytics server.
 * @param project - The project id.
 * @param sig - The signature of the body.
 * @returns The URL.
 * @example
 * ingestUrl("https://analytics.kitto.studio", "mm", "c2ln"); // "https://analytics.kitto.studio/v1/ingest/mm?sig=c2ln"
 */
export function ingestUrl(endpoint: string, project: string, sig: string): string {
  return `${endpoint.replace(/\/+$/, "")}/v1/ingest/${encodeURIComponent(project)}?sig=${sig}`;
}

/**
 * The outcome of a status code: `200` accepted; `400`, `401`, `413` lost; `404` missing; `429`
 * quiet; anything else retry.
 *
 * @param status - The HTTP status, or `0` for a timeout or a network error.
 * @returns The outcome.
 * @example
 * outcomeOf(413); // "lost"
 */
export function outcomeOf(status: number): SendOutcome {
  if (status === 200) return "accepted";
  if (status === 400 || status === 401 || status === 413) return "lost";
  if (status === 404) return "missing";
  return status === 429 ? "quiet" : "retry";
}

/**
 * Whether a value is a list of strings.
 *
 * @param list - The value.
 * @returns Whether it is one.
 */
function strings(list: unknown): boolean {
  return Array.isArray(list) && list.every(item => typeof item === "string");
}

/**
 * Whether a value is a `control` of contract 02.
 *
 * @param value - The value.
 * @returns Whether every member has its type.
 */
export function isControl(value: unknown): value is Control {
  if (!isObject(value)) return false;
  return (
    typeof value.collect === "boolean" &&
    typeof value.sample === "number" &&
    Number.isInteger(value.sample) &&
    value.sample >= 1 &&
    (value.only === null || strings(value.only)) &&
    strings(value.off) &&
    typeof value.quietHours === "number" &&
    Number.isFinite(value.quietHours) &&
    value.quietHours >= 0
  );
}

/**
 * The parsed body of a `200`, or `undefined` when it is not the answer of contract 02.
 *
 * @param text - The body text.
 * @returns The status and the control.
 */
export function readAnswer(text: string): { control: Control } | undefined {
  try {
    const answer: unknown = JSON.parse(text);
    return isObject(answer) && typeof answer.status === "string" && isControl(answer.control)
      ? { control: answer.control }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `quietHours` of a `429` body; `1` when the body does not say.
 *
 * @param text - The body text.
 * @returns The hours to stay quiet.
 */
export function quietHoursOf(text: string): number {
  try {
    const body: unknown = JSON.parse(text);
    const hours = isObject(body) && isObject(body.control) ? body.control.quietHours : undefined;
    return typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? hours : 1;
  } catch {
    return 1;
  }
}

/** The answer of one request: its status and its body text. */
export type Reply = { status: number; text: string };

/** One request: the URL, the exact body text and what to do with the answer. */
export type PostRequest = {
  /** The request URL. */
  url: string;
  /** The exact body text. */
  body: string;
  /** Called once: with the reply, or with nothing on a timeout or a network error. */
  done: (answer?: Reply) => void;
};

/**
 * Posts one body through `seams.fetch` with the time limit. `seams.fetch` is called at once; the
 * answer comes to `done` as the status and the text, or `undefined` on a timeout or a network
 * error. The timer and the callbacks run through `guard`.
 *
 * @param scope - The module scope.
 * @param guard - The guard.
 * @param request - The URL, the exact body text and what to do with the answer.
 */
export function post(scope: Scope, guard: GuardApi, request: PostRequest): void {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = guard.wrap("transport", (answer?: Reply) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    request.done(answer);
  });
  const controller = new AbortController();
  timer = setTimeout(
    guard.wrap("transport", () => {
      controller.abort();
      finish();
    }),
    scope.transport.requestMs
  );
  try {
    scope.seams
      .fetch(request.url, { method: "POST", body: request.body, signal: controller.signal })
      .then(async response => ({ status: response.status, text: await response.text() }))
      .then(
        answer => finish(answer),
        () => finish()
      );
  } catch {
    finish();
  }
}

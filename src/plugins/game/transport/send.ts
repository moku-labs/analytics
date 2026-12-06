/**
 * @file game plugin — one request to the collector's server and the reading of its answer by
 * contract 02: `POST {endpoint}/v1/ingest/{project}?sig=…`, `POST …/v1/receipt/{project}?sig=…`,
 * `POST …/v1/forget/{project}?sig=…` or `GET …/v1/time/{project}?nonce=…`, `content-type: text/plain;charset=UTF-8` (set by the fetch
 * seam), no custom header, an `AbortController` at `requestMs`.
 */
import type { Control, SignedTime } from "../../../protocol";
import { isSignedTime } from "../clock/verify";
import type { GuardApi } from "../guard/api";
import { isObject, noop } from "../store";
import type { Scope } from "../types";

/**
 * The URL of one time request.
 *
 * @param endpoint - The analytics server.
 * @param project - The project id.
 * @param nonce - The caller's nonce, base64url characters.
 * @returns The URL.
 * @example
 * timeUrl("https://analytics.kitto.studio", "mm", "Qm3x"); // "https://analytics.kitto.studio/v1/time/mm?nonce=Qm3x"
 */
export function timeUrl(endpoint: string, project: string, nonce: string): string {
  return `${endpoint.replace(/\/+$/, "")}/v1/time/${encodeURIComponent(project)}?nonce=${nonce}`;
}

/**
 * The URL of one receipt request.
 *
 * @param endpoint - The analytics server.
 * @param project - The project id.
 * @param sig - The signature of the body.
 * @returns The URL.
 * @example
 * receiptUrl("https://analytics.kitto.studio", "mm", "c2ln"); // "https://analytics.kitto.studio/v1/receipt/mm?sig=c2ln"
 */
export function receiptUrl(endpoint: string, project: string, sig: string): string {
  return `${endpoint.replace(/\/+$/, "")}/v1/receipt/${encodeURIComponent(project)}?sig=${sig}`;
}

/**
 * The URL of one forget request.
 *
 * @param endpoint - The analytics server.
 * @param project - The project id.
 * @param sig - The signature of the body.
 * @returns The URL.
 * @example
 * forgetUrl("https://analytics.kitto.studio", "mm", "c2ln"); // "https://analytics.kitto.studio/v1/forget/mm?sig=c2ln"
 */
export function forgetUrl(endpoint: string, project: string, sig: string): string {
  return `${endpoint.replace(/\/+$/, "")}/v1/forget/${encodeURIComponent(project)}?sig=${sig}`;
}

/** The longest pause after failed sends, in starts. */
export const longestPause = 8;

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
 * @returns The control, and the signed time when the answer carries one of the right shape.
 */
export function readAnswer(text: string): { control: Control; time?: SignedTime } | undefined {
  try {
    const answer: unknown = JSON.parse(text);
    if (!isObject(answer) || typeof answer.status !== "string" || !isControl(answer.control)) {
      return undefined;
    }
    return isSignedTime(answer.time)
      ? { control: answer.control, time: answer.time }
      : { control: answer.control };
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

/**
 * The parsed body of a `200` of the forget endpoint, or `undefined` when it is not
 * `{ taken: boolean }`. `quietHours` is the server's, `1` when the body does not say.
 *
 * @param text - The body text.
 * @returns Whether the server took the request, and how long to stay quiet when it did not.
 */
export function readForgetAnswer(text: string): { taken: boolean; quietHours: number } | undefined {
  try {
    const body: unknown = JSON.parse(text);
    if (!isObject(body) || typeof body.taken !== "boolean") return undefined;
    const hours = body.quietHours;
    return {
      taken: body.taken,
      quietHours: typeof hours === "number" && Number.isFinite(hours) && hours > 0 ? hours : 1
    };
  } catch {
    return undefined;
  }
}

/** The answer of one request: its status and its body text. */
export type Reply = { status: number; text: string };

/** One request: the method, the URL, the exact body text and what to do with the answer. */
export type PostRequest = {
  /** `"POST"` by default; the time endpoint is a `"GET"` with no body. */
  method?: "GET" | "POST";
  /** The request URL. */
  url: string;
  /** The exact body text; none for a `"GET"`. */
  body?: string;
  /**
   * Run the callbacks even after the fuse is blown (a failure in them is still counted). For a
   * caller that owes an answer exactly once, whatever happens.
   */
  always?: boolean;
  /** Called once: with the reply, or with nothing on a timeout or a network error. */
  done: (answer?: Reply) => void;
};

/**
 * Sends one request through `seams.fetch` with the time limit. `seams.fetch` is called at once; the
 * answer comes to `done` as the status and the text, or `undefined` on a timeout or a network
 * error. The timer and the callbacks run through `guard`.
 *
 * @param scope - The module scope.
 * @param guard - The guard.
 * @param request - The method, the URL, the exact body text and what to do with the answer.
 */
export function post(scope: Scope, guard: GuardApi, request: PostRequest): void {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guarded = <Inputs extends unknown[]>(
    fn: (...values: Inputs) => void
  ): ((...values: Inputs) => void) =>
    request.always === true
      ? (...values) => {
          guard.read(
            "transport",
            () => {
              fn(...values);
            },
            noop
          );
        }
      : guard.wrap("transport", fn);
  const finish = guarded((answer?: Reply) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    request.done(answer);
  });
  const controller = new AbortController();
  timer = setTimeout(
    guarded(() => {
      controller.abort();
      finish();
    }),
    scope.transport.requestMs
  );
  try {
    const init = { method: request.method ?? "POST", signal: controller.signal };
    scope.seams
      .fetch(request.url, request.body === undefined ? init : { ...init, body: request.body })
      .then(async response => ({ status: response.status, text: await response.text() }))
      .then(
        answer => finish(answer),
        () => finish()
      );
  } catch {
    finish();
  }
}

/**
 * @file game plugin — the wire to the collector's server, shared by every module that speaks to it:
 * the URLs of contract 02 (`POST {endpoint}/v1/ingest/{project}?sig=…`, `POST …/v1/receipt/{project}?sig=…`,
 * `POST …/v1/forget/{project}?sig=…`, `GET …/v1/time/{project}?nonce=…`), one request through
 * `seams.fetch` (`content-type: text/plain;charset=UTF-8` set by the fetch seam, no custom header,
 * an `AbortController` at `requestMs`) and the check of a signed time's shape.
 */
import type { SignedTime } from "../../protocol";
import type { GuardApi } from "./modules";
import { isObject, noop } from "./store";
import type { Scope } from "./types";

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
 * Whether a value is a `SignedTime` of contract 02: a whole, non-negative time and two strings.
 *
 * @param value - The value.
 * @returns Whether every member has its type.
 */
export function isSignedTime(value: unknown): value is SignedTime {
  return (
    isObject(value) &&
    typeof value.now === "number" &&
    Number.isSafeInteger(value.now) &&
    value.now >= 0 &&
    typeof value.nonce === "string" &&
    typeof value.sig === "string"
  );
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

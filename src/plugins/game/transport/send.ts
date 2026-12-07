/**
 * @file game plugin — the reading of the collector's answers by contract 02 for the transport: the
 * outcome of a status code, the `control` of a `200`, the `quietHours` of a `429` and the answer of
 * the forget endpoint. The requests themselves are sent by `post` of `wire.ts`.
 */
import type { Control, SignedTime } from "../../../protocol";
import { isObject } from "../store";
import { isRefusedStatus, isSignedTime } from "../wire";

/**
 * What the transport does with a packet after an answer: `accepted` (drop it, store `control`,
 * `day` and `time`), `lost` (drop it, counted), `missing` (`404`: drop it and pause a day), `quiet`
 * (`429`: keep it and obey `quietHours`), `retry` (keep it and stop until the next start).
 */
export type SendOutcome = "accepted" | "lost" | "missing" | "quiet" | "retry";

/** The outcome of the statuses that each have one of their own; the refused ones are `lost`. */
const outcomeByStatus: Readonly<Record<number, SendOutcome>> = {
  200: "accepted",
  404: "missing",
  429: "quiet"
};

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
  if (isRefusedStatus(status)) return "lost";
  return outcomeByStatus[status] ?? "retry";
}

/**
 * Whether a value is a list of strings.
 *
 * @param list - The value.
 * @returns Whether it is one.
 */
function isStringList(list: unknown): boolean {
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
    (value.only === null || isStringList(value.only)) &&
    isStringList(value.off) &&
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
    const hasStatus = isObject(answer) && typeof answer.status === "string";
    if (!hasStatus || !isControl(answer.control)) return undefined;
    return isSignedTime(answer.time)
      ? { control: answer.control, time: answer.time }
      : { control: answer.control };
  } catch {
    return undefined;
  }
}

/**
 * Whether a value is a number of hours the server can ask for: finite and above 0.
 *
 * @param value - The value.
 * @returns Whether it is one.
 * @example
 * isPositiveHours(6); // true
 * isPositiveHours(0); // false
 */
function isPositiveHours(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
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
    return isPositiveHours(hours) ? hours : 1;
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
      quietHours: isPositiveHours(hours) ? hours : 1
    };
  } catch {
    return undefined;
  }
}

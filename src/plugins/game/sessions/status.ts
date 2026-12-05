/**
 * @file game plugin — the status of a session that ended without its end record, worked out from
 * its trail (§6).
 */
import type { Trail } from "./trail";

/**
 * The status of a `session.end` record.
 */
export type EndStatus = "ok" | "exited" | "unhandled" | "crashed" | "abnormal";

/**
 * The status of a session found open in the trail at a start: in the background at the end →
 * `exited`; an error was seen → `unhandled`; the engine reported a crash reason (none today,
 * request N-3) → `crashed`; otherwise `abnormal`.
 *
 * @param trail - The trail the previous start left.
 * @returns The status of its `session.end`.
 * @example
 * endStatusOf({ id: "s-91c2", start: 0, t: 120, background: true, error: false, kept: true }); // "exited"
 */
export function endStatusOf(trail: Trail): EndStatus {
  if (trail.background) return "exited";
  if (trail.error) return "unhandled";
  return trail.reason === undefined ? "abnormal" : "crashed";
}

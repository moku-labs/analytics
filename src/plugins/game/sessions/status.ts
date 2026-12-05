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
 * @param _trail - The trail the previous start left.
 * @throws {Error} Always, until build stage 3.
 * @example
 * endStatusOf({ id: "s-91c2", start: 0, t: 120, background: true, error: false }); // "exited"
 */
export function endStatusOf(_trail: Trail): EndStatus {
  throw new Error("not implemented");
}

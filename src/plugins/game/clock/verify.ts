/**
 * @file game plugin — the check of a signed server time: the nonce, then `seams.verify` over
 * `{project}.{nonce}.{now}` with the public `timeKey`. A check that fails, stalls past `requestMs` or
 * is not available counts as no sample.
 */
import type { SignedTime } from "../../../protocol";
import type { GameContext } from "../types";

/**
 * The text the server signs for a time sample.
 *
 * @param _project - The project id.
 * @param _nonce - The caller's nonce.
 * @param _now - The server time, ms since the epoch.
 * @throws {Error} Always, until build stage 7.
 * @example
 * signedText("mm", "p-7f3a", 1796472000000); // "mm.p-7f3a.1796472000000"
 */
export function signedText(_project: string, _nonce: string, _now: number): string {
  throw new Error("not implemented");
}

/**
 * Checks a signed time against the nonce that was sent. Resolves `false` for a wrong nonce, a wrong
 * signature, a stall past `requestMs` or a missing `crypto.subtle`. Never rejects.
 *
 * @param _ctx - The plugin context.
 * @param _time - The signed time of an answer.
 * @param _nonce - The nonce the request carried.
 * @throws {Error} Always, until build stage 7.
 */
export function verifyTime(_ctx: GameContext, _time: SignedTime, _nonce: string): Promise<boolean> {
  throw new Error("not implemented");
}

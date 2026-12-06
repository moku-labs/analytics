/**
 * @file game plugin — the check of a signed server time: the nonce, then `seams.verify` over
 * `{project}.{nonce}.{now}` with the public `timeKey`. A check that fails, stalls past `requestMs` or
 * is not available counts as no sample.
 */
import type { SignedTime } from "../../../protocol";
import type { Scope } from "../types";
import { isSignedTime } from "../wire";

/**
 * The text the server signs for a time sample.
 *
 * @param project - The project id.
 * @param nonce - The caller's nonce.
 * @param now - The server time, ms since the epoch.
 * @returns The text.
 * @example
 * signedText("mm", "p-7f3a", 1796472000000); // "mm.p-7f3a.1796472000000"
 */
export function signedText(project: string, nonce: string, now: number): string {
  return `${project}.${nonce}.${now}`;
}

/**
 * The signed time of the time endpoint's `200` body, or `undefined` when it is not one.
 *
 * @param text - The body text.
 * @returns The signed time.
 */
export function readTime(text: string): SignedTime | undefined {
  try {
    const body: unknown = JSON.parse(text);
    return isSignedTime(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks a signed time against the nonce that was sent. Resolves `false` for a wrong nonce, a wrong
 * signature, a missing `timeKey`, a seam that throws, a stall past `requestMs` or a missing
 * `crypto.subtle`. Never rejects.
 *
 * @param scope - The module scope.
 * @param time - The signed time of an answer.
 * @param nonce - The nonce the request carried.
 * @returns Whether the time is genuine and answers this request.
 */
export function verifyTime(scope: Scope, time: SignedTime, nonce: string): Promise<boolean> {
  const { config, seams, transport } = scope;
  if (config.timeKey === "" || nonce === "" || time.nonce !== nonce) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => {
      resolve(false);
    }, transport.requestMs);
    const done = (genuine: boolean) => {
      clearTimeout(timer);
      resolve(genuine);
    };
    try {
      const text = signedText(config.project, nonce, time.now);
      seams.verify(config.timeKey, text, time.sig).then(
        genuine => {
          done(genuine === true);
        },
        () => {
          done(false);
        }
      );
    } catch {
      done(false);
    }
  });
}

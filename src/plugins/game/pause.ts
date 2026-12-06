/**
 * @file game plugin — the pause after failed sends, counted in starts: the packets keep one under
 * `control`, the forget request keeps its own. Both read it back from storage and both double it.
 */
import { isCount, isObject } from "./store";

/** The longest pause after failed sends, in starts. */
export const longestPause = 8;

/** A pause: its length in starts and the starts left of it. */
export type Pause = { length: number; left: number };

/**
 * Whether a stored value is a pause: a whole length and a whole count of starts left.
 *
 * @param value - The stored value.
 * @returns Whether both members are whole numbers of at least 0.
 * @example
 * isPause({ length: 2, left: 1 }); // true
 */
export function isPause(value: unknown): value is Pause {
  return isObject(value) && isCount(value.length) && isCount(value.left);
}

/**
 * The pause after one more failed send: the length doubles from 1 up to `longestPause`, and the
 * starts left are the length less the start that failed.
 *
 * @param pause - The pause so far.
 * @returns The next pause.
 * @example
 * doubledPause({ length: 2, left: 0 }); // { length: 4, left: 3 }
 */
export function doubledPause(pause: Pause): Pause {
  const length = Math.min(Math.max(1, pause.length * 2), longestPause);
  return { length, left: length - 1 };
}

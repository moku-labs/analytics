/**
 * @file The cursor of the sweep (delta spec A3): one `cursors` row, `name = 'forget'`, JSON text
 * with a fixed key order, so two equal texts are the same state and a compare-and-set on the text
 * is right. `n` grows with every pass, `slice` with every ending batch, `ended` is the time the last
 * pass went idle.
 */

/**
 * The state of the sweep.
 *
 * @example
 * const cursor: Cursor = { n: 3, state: "walking", days: ["2026-12-04", "2026-12-05"], day: "2026-12-04", reached: 41_201, slice: 0, ended: 1796472000000 };
 */
export type Cursor = {
  /** The pass, one more with every begin. */
  n: number;
  /** What the next step does. */
  state: "idle" | "listing" | "walking" | "ending";
  /** The days the pass walks, ascending. */
  days: string[];
  /** The day being walked, or the last walked day while it was open; `""` otherwise. */
  day: string;
  /** The first packet id of `day` not walked yet. */
  reached: number;
  /** Ending batches of this pass so far. */
  slice: number;
  /** When the last pass went idle, ms; 0 before the first. */
  ended: number;
};

/**
 * The cursor of a database with no `forget` row in `cursors`: idle, pass 0.
 *
 * @example
 * cursorText(idleCursor); // '{"n":0,"state":"idle","days":[],"day":"","reached":0,"slice":0,"ended":0}'
 */
export const idleCursor: Cursor = Object.freeze({
  n: 0,
  state: "idle",
  days: [],
  day: "",
  reached: 0,
  slice: 0,
  ended: 0
}) as Cursor;

/**
 * The stored text of a cursor, keys always in the same order.
 *
 * @param cursor - The cursor.
 * @returns The JSON text.
 * @example
 * cursorText({ ...idleCursor, n: 1, state: "listing" }); // '{"n":1,"state":"listing","days":[],"day":"","reached":0,"slice":0,"ended":0}'
 */
export function cursorText(cursor: Cursor): string {
  const { n, state, days, day, reached, slice, ended } = cursor;
  return JSON.stringify({ n, state, days, day, reached, slice, ended });
}

/**
 * The cursor of a stored text, or the idle cursor of pass 0 for no row (or a text that is not a
 * cursor, which the next compare-and-set then fails on, changing nothing).
 *
 * @param text - The `value` of the row, or `null`.
 * @returns The cursor.
 * @example
 * cursorOf(null); // idleCursor
 */
export function cursorOf(text: string | null | undefined): Cursor {
  if (typeof text !== "string") return idleCursor;
  try {
    const value: Cursor = JSON.parse(text);
    return typeof value.n === "number" && Array.isArray(value.days) ? value : idleCursor;
  } catch {
    return idleCursor;
  }
}

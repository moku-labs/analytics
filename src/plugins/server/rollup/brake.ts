/**
 * @file The read brake of the nightly counts that read raw packets (spec 04: the funnel and the
 * players per cell). The rows one chunk read last time are kept in a cursor with the packets they
 * were read over; tonight's guess for a chunk is that measure scaled to tonight's packets, and the
 * night runs the chunks whose guessed sum stays within the project's limit.
 */
import type { Night } from "./night";

/**
 * The rows one chunk read on an earlier night, and the packets of that night.
 *
 * @example
 * const measure: ReadMeasure = { rows: 420_000, packets: 10_000 };
 */
export type ReadMeasure = {
  /** Rows one chunk read, as D1 reports them (`meta.rows_read`). */
  rows: number;
  /** The packets the measured night counted over. */
  packets: number;
};

/**
 * The measure stored in a cursor, or `undefined` when there is none or it is not a measure.
 *
 * @param night - The night.
 * @param name - The cursor, such as `funnel:read`.
 * @returns The measure.
 * @example
 * measureOf(night, "players:read"); // { rows: 420_000, packets: 10_000 }
 */
export function measureOf(night: Night, name: string): ReadMeasure | undefined {
  const stored = night.cursors.get(name);
  if (typeof stored !== "string") return;
  const parsed: Partial<ReadMeasure> = JSON.parse(stored);
  if (typeof parsed.rows !== "number" || typeof parsed.packets !== "number") return;
  return { rows: parsed.rows, packets: parsed.packets };
}

/**
 * The chunks tonight may run: one without a measure (to take it); else as many as the guess, the
 * measure scaled to tonight's packets, keeps within the limit, at most `chunks` and `most`.
 *
 * @param measure - The measure of an earlier night, or `undefined`.
 * @param packets - Tonight's packets.
 * @param chunks - `B`: the chunks of tonight's packets.
 * @param limit - The rows the night may read.
 * @param most - The fixed bound of chunks a night.
 * @returns The chunks planned and the guess of one chunk's reads.
 * @example
 * plannedOf({ rows: 400, packets: 5 }, 5, 2, 1000, 20); // { planned: 2, guess: 400 }
 */
export function plannedOf(
  measure: ReadMeasure | undefined,
  packets: number,
  chunks: number,
  limit: number,
  most: number
): { planned: number; guess: number } {
  if (!measure || measure.packets <= 0) return { planned: Math.min(1, chunks), guess: 0 };
  const guess = (measure.rows * packets) / measure.packets;
  const fitting = guess > 0 ? Math.floor(limit / guess) : chunks;
  return { planned: Math.min(fitting, chunks, most), guess };
}

/**
 * @file game plugin — `perf`: frames and slow frames (over two 16.7 ms budgets, 33.4 ms) per
 * screen through `time.onFrame`, and `perf.summary` with one `perf.slow-screen` at the end of a
 * session and at a background. The frame callback allocates nothing.
 */
import type { GameContext } from "../types";

/**
 * The perf module.
 */
export type PerfApi = {
  /** Registers the frame callback on `time.onFrame` and returns its remover. */
  listen(): () => void;
  /** The current flow node changed: the per-screen entry is looked up once here, not per frame. */
  screen(node: string): void;
  /**
   * Records `perf.summary` (`fps`, `slowShare`, `textureMb` when the renderer is in the app) and
   * `perf.slow-screen` for the screen with the highest slow share above 0.1.
   */
  summary(): void;
  /** Frames over seconds in the foreground, for `session.end`. */
  fps(): number;
};

/**
 * Builds the perf module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createPerfApi(_ctx: GameContext): PerfApi {
  throw new Error("not implemented");
}

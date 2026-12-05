/**
 * @file game plugin — `perf`: frames and slow frames (over two 16.7 ms budgets, 33.4 ms) per
 * screen through `time.onFrame`, and `perf.summary` with one `perf.slow-screen` at the end of a
 * session and at a background. The frame callback allocates nothing.
 */
import { rendererPlugin, timePlugin } from "@moku-labs/game";
import type { FieldValue } from "../../../protocol";
import type { RecordsApi } from "../records/api";
import { noop } from "../store";
import type { Scope, ScreenCount } from "../types";

/**
 * The perf module.
 */
export type PerfApi = {
  /** Registers the frame callback on `time.onFrame` and returns its remover. */
  listen(): () => void;
  /** The current flow node changed: the per-screen entry is looked up once here, not per frame. */
  screen(node: string): void;
  /** Counts one frame of `delta` milliseconds; never throws, allocates nothing. */
  frame(time: { readonly delta: number }): void;
  /**
   * Records `perf.summary` (`fps`, `slowShare`, `textureMb` when the renderer is in the app) and
   * `perf.slow-screen` for the screen with the highest slow share above 0.1, then starts the counts
   * again. Nothing without a frame.
   */
  summary(): void;
  /** Frames over seconds in the foreground, for `session.end`; `null` without a frame. */
  fps(): number | null;
};

/** Two frame budgets of 16.7 ms: a slower frame is a stutter the player sees. */
const slowFrameMs = 33.4;

/** A screen with a larger share of slow frames is reported. */
const slowScreenShare = 0.1;

/**
 * A share rounded to four places.
 *
 * @param part - The part.
 * @param whole - The whole, above zero.
 * @returns The share.
 */
const share = (part: number, whole: number): number => Math.round((part / whole) * 10_000) / 10_000;

/**
 * The screen with the highest slow share above 0.1, if any.
 *
 * @param screens - The per-screen counts.
 * @returns The screen and its share, or `undefined`.
 */
function slowestScreen(
  screens: ReadonlyMap<string, ScreenCount>
): { screen: string; slowShare: number } | undefined {
  let found: { screen: string; slowShare: number } | undefined;
  for (const [screen, count] of screens) {
    if (count.frames === 0) continue;
    const slowShare = share(count.slow, count.frames);
    if (slowShare > slowScreenShare && slowShare > (found?.slowShare ?? 0)) {
      found = { screen, slowShare };
    }
  }
  return found;
}

/**
 * Builds the perf module.
 *
 * @param scope - The module scope.
 * @param records - The records module.
 * @returns The perf module.
 */
export function createPerfApi(scope: Scope, records: RecordsApi): PerfApi {
  const { state } = scope;

  const frame: PerfApi["frame"] = time => {
    try {
      if (!state.on) return;
      const perf = state.perf;
      const slow = time.delta > slowFrameMs ? 1 : 0;
      perf.frames += 1;
      perf.slow += slow;
      perf.seconds += time.delta / 1000;
      if (perf.current !== undefined) {
        perf.current.frames += 1;
        perf.current.slow += slow;
      }
    } catch {
      // A frame that cannot be counted is skipped: the game's frame goes on.
    }
  };

  const screen: PerfApi["screen"] = node => {
    const screens = state.perf.screens;
    const found = screens.get(node);
    if (found !== undefined) {
      state.perf.current = found;
      return;
    }
    const created = { frames: 0, slow: 0 };
    screens.set(node, created);
    state.perf.current = created;
  };

  const fps: PerfApi["fps"] = () => {
    const { frames, seconds } = state.perf;
    // oxlint-disable-next-line unicorn/no-null -- `fps` is null on the wire when no frame was drawn
    return seconds > 0 ? Math.round((frames / seconds) * 10) / 10 : null;
  };

  const textureMb = (): { textureMb?: FieldValue } => {
    const host = scope.host;
    if (host === undefined || !host.has(rendererPlugin.name)) return {};
    return { textureMb: host.require(rendererPlugin).stats().textureMb };
  };

  const summary: PerfApi["summary"] = () => {
    const perf = state.perf;
    if (perf.frames === 0) return;
    records.add("perf.summary", "info", "perf", {
      fps: fps(),
      slowShare: share(perf.slow, perf.frames),
      ...textureMb()
    });
    const slowest = slowestScreen(perf.screens);
    if (slowest !== undefined) records.add("perf.slow-screen", "warn", "perf", slowest);
    perf.frames = 0;
    perf.slow = 0;
    perf.seconds = 0;
    for (const count of perf.screens.values()) {
      count.frames = 0;
      count.slow = 0;
    }
  };

  const listen: PerfApi["listen"] = () => {
    const host = scope.host;
    if (host === undefined) return noop;
    return host.require(timePlugin).onFrame("render", frame);
  };

  return { listen, screen, frame, summary, fps };
}

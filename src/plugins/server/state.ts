/**
 * @file The state factory of the server plugin: empty isolate caches.
 */
import type { ServerContext, State } from "./types";

/**
 * Creates the empty state of one isolate. Nothing here is a source of truth: an isolate may be
 * dropped at any time and every cache is filled again from the databases.
 *
 * @returns Empty caches, no time key.
 */
export function createState(): State {
  return {
    projects: new Map(),
    budget: new Map(),
    timeKey: undefined,
    pending: new Map(),
    uniqueRead: new Map(),
    quarantine: new Map(),
    warned: new Set(),
    lastReceived: 0
  };
}

/**
 * The server time of one request, later than any this isolate gave before. The gate of the
 * player statements matches the packet row by `received_at`, so a repeat inside the same
 * millisecond must not carry the same value as the row it repeats.
 *
 * @param state - The plugin state.
 * @returns Server time, ms, unique in this isolate.
 * @example
 * const now = receivedAt(ctx.state); // Date.now(), or one more than the last one given
 */
export function receivedAt(state: State): number {
  state.lastReceived = Math.max(Date.now(), state.lastReceived + 1);
  return state.lastReceived;
}

/**
 * Logs a warning the first time this isolate meets it, and never again: a missing setting would
 * otherwise write one line per request.
 *
 * @param ctx - The plugin context.
 * @param event - The warning, `analytics:<what>`.
 */
export function warnOnce(ctx: ServerContext, event: string): void {
  if (ctx.state.warned.has(event)) return;
  ctx.state.warned.add(event);
  ctx.log.warn(event);
}

/**
 * @file The state factory of the server plugin: empty isolate caches.
 */
import type { State } from "./types";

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
    uniqueRead: new Map()
  };
}

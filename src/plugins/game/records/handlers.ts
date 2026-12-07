/**
 * @file game plugin — economy and progress read from the save: the values at the currency paths and
 * the progress paths of the schema are compared at every `flow:edge` with the values seen before.
 * A load, a restore or a rollback only takes the new values as the baseline, so history is never
 * recorded twice.
 */
import type { Kit } from "../kit";
import type { GameHooks, Scope } from "../types";
import type { PlayerReader } from "./consent";
import { valueAt } from "./consent";

/**
 * The watcher of the save paths.
 */
export type Watcher = {
  /** Takes the current values as the baseline, recording nothing. */
  sync(): void;
  /**
   * For each currency path whose value changed between two numbers: `economy.earn` or
   * `economy.spend` with `sum` the absolute difference, `balance` the new value and `where` from
   * `schema.where["node/outcome"]`, else `"other"`. A progress track with `path` gives
   * `progress.complete` when the value there changes to one of its steps. The player save is read
   * here unless the caller already holds it. An edge that changed nothing in the save
   * (`event.patches.doc` empty) returns at once.
   */
  edge(event: Parameters<GameHooks["flow:edge"]>[0], player?: unknown): void;
};

/** One watched save path. */
type Watched = { key: string; path: readonly string[] };

/**
 * Whether an edge changed nothing in the save: its document patches are an empty list.
 *
 * @param event - The edge.
 * @returns Whether the save is as it was.
 * @example
 * if (isSaveUnchanged(event)) return; // nothing to compare
 */
export function isSaveUnchanged(event: Parameters<GameHooks["flow:edge"]>[0]): boolean {
  const doc: unknown = event.patches?.doc;
  return Array.isArray(doc) && doc.length === 0;
}

/**
 * Builds the watcher.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @param readPlayer - The reader of the committed player.
 * @returns The watcher.
 */
export function createWatcher(scope: Scope, kit: Kit, readPlayer: PlayerReader): Watcher {
  const { state, config } = scope;
  // The watch keys are built once here, not at every edge.
  const currencies = Object.entries(config.schema.economy ?? {}).map(([currency, path]) => ({
    currency,
    path,
    key: `economy:${currency}`
  }));
  const tracks = Object.entries(config.schema.progress ?? {}).flatMap(([track, entry]) =>
    entry.path === undefined
      ? []
      : [{ track, steps: entry.steps, path: entry.path, key: `progress:${track}` }]
  );
  const watchedPaths: readonly Watched[] = [...currencies, ...tracks];

  /**
   * The value at a path now and the one seen before; the new one becomes the baseline.
   *
   * @param player - The player save.
   * @param key - The watch key.
   * @param path - The save path.
   * @returns The value before and the value now.
   */
  const step = (player: unknown, key: string, path: readonly string[]) => {
    const before = state.records.watched.get(key);
    const after = valueAt(player, path);
    state.records.watched.set(key, after);
    return { before, after };
  };

  const takeBaseline = (player: unknown) => {
    for (const { key, path } of watchedPaths) state.records.watched.set(key, valueAt(player, path));
  };

  const sync: Watcher["sync"] = () => {
    takeBaseline(readPlayer());
  };

  const economy = (player: unknown, where: string) => {
    for (const { currency, path, key } of currencies) {
      const { before, after } = step(player, key, path);
      const isChange = typeof before === "number" && typeof after === "number" && before !== after;
      if (!isChange) continue;
      const name = after > before ? "economy.earn" : "economy.spend";
      const sum = Math.abs(after - before);
      kit.records.add(name, "info", "economy", { currency, sum, balance: after, where });
    }
  };

  const progress = (player: unknown) => {
    for (const { track, steps, path, key } of tracks) {
      const { before, after } = step(player, key, path);
      if (after === before || typeof after !== "string" || !steps.includes(after)) continue;
      kit.records.add("progress.complete", "info", "progress", { track, step: after });
    }
  };

  const edge: Watcher["edge"] = (event, player) => {
    if (isSaveUnchanged(event)) return;
    const save = player ?? readPlayer();

    // Collecting is off: the values only become the baseline.
    if (!state.core.on) {
      takeBaseline(save);
      return;
    }

    // Compare the values with the ones seen before, and record what changed.
    economy(save, config.schema.where?.[`${event.node}/${event.outcome}`] ?? "other");
    progress(save);
  };

  return { sync, edge };
}

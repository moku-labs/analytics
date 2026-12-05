/**
 * @file game plugin — the `flow:edge` handler of `records`: economy from the currency paths of the
 * save, progress by save path, and the consent switch.
 */
import type { GameContext, GameHooks } from "../types";

/**
 * Builds the `flow:edge` handler. For each patch of the committed save on a currency path of
 * `schema.economy` with numbers on both sides: `economy.earn` or `economy.spend` with `sum` the
 * absolute difference, `balance` the new value and `where` from `schema.where["node/outcome"]`,
 * else `"other"`. A progress track with `path` gives `progress.complete` when the value there
 * changes to one of its steps. A change of the value at `schema.consent` switches the collector.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createEdgeHandler(_ctx: GameContext): GameHooks["flow:edge"] {
  throw new Error("not implemented");
}

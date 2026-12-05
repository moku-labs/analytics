/**
 * @file game plugin — the log sink of `records`: warn and above become `log.<event>` records with
 * only the fields `schema.log` allows; an entry the schema does not know is `log.unknown` with its
 * level and no fields. Until `@moku-labs/common` can remove a sink (request C-1) it stays registered
 * and checks `state.on`.
 */
import type { LogSink } from "@moku-labs/common/browser";
import type { GameContext } from "../types";

/**
 * Builds the log sink that `onStart` adds with `ctx.log.addSink`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createLogSink(_ctx: GameContext): LogSink {
  throw new Error("not implemented");
}

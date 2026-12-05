/**
 * @file game plugin — the effect `analytics.track`, its handler and `trackOf`. The effect is
 * declared without `fast: "run"` (D9): a fast walk (a restore, a replay, a headless catch-up)
 * records nothing, so history is never sent twice.
 */
import { defineEffect, type Flow } from "@moku-labs/game";
import type { Schema, SchemaInput } from "../../protocol";
import type { GameContext, Track, TrackInput } from "./types";

/**
 * The effect `analytics.track`: a node starts it with `fx.start`, never awaits it.
 *
 * @example
 * fx.start(trackEffect({ name: "album.packOpened", fields: { fresh: true } }));
 */
export const trackEffect: Flow.Effect<TrackInput, undefined, undefined> = defineEffect<
  TrackInput,
  undefined
>("analytics.track");

/**
 * Registers the one handler of `analytics.track` on `ctx.require(flowPlugin).fx`, guarded; it
 * hands each payload to `records.add`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function registerTrack(_ctx: GameContext): () => void {
  throw new Error("not implemented");
}

/**
 * Binds the typed creators to a game's schema: the event name, the field names and the values are
 * typed from it (`defineSchema` infers with `const`), so a wrong name or value does not compile. No
 * type parameter is written at a call site.
 *
 * @param _schema - The game's schema, from `defineSchema`.
 * @throws {Error} Always, until build stage 3.
 * @example
 * export const track = trackOf(schema); // core/analytics.ts of a game
 */
export function trackOf<S extends SchemaInput>(_schema: Schema<S>): Track<S> {
  throw new Error("not implemented");
}

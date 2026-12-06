/**
 * @file game plugin — the effect `analytics.track`, its handler and `trackOf`. The effect is
 * declared without `fast: "run"` (D9): a fast walk (a restore, a replay, a headless catch-up)
 * records nothing, so history is never sent twice.
 */
import { defineEffect, type Flow, flowPlugin } from "@moku-labs/game";
import type { Schema, SchemaInput } from "../../protocol";
import type { Kit } from "./kit";
import { noop } from "./store";
import type { Scope, Track, TrackCreators, TrackFields, TrackInput } from "./types";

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
 * hands each payload to `records.track`.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @returns The remover.
 */
export function registerTrack(scope: Scope, kit: Kit): () => void {
  const host = scope.host;
  if (host === undefined) return noop;
  const handler = kit.guard.wrap("track", (payload: TrackInput): undefined => {
    if (scope.state.core.started) kit.records.track(payload);
    return undefined;
  });
  return trackEffect.handle(host.require(flowPlugin).fx, handler);
}

/**
 * The creators over one way of handing out a `TrackInput`.
 *
 * @param out - What a creator returns for an input.
 * @returns The creators.
 */
function creatorsOf<S extends SchemaInput, Result>(
  out: (input: TrackInput) => Result
): TrackCreators<S, Result> {
  const free = (name: string, fields: TrackFields) => out({ name: `game.${name}`, fields });
  // The cast stays: the arguments are typed from the generic `S` (`StepOf`), not relatable to string.
  return Object.assign(free, {
    progress: (track: string, step: string, event: string) =>
      out({ name: `progress.${event}`, fields: { track, step } }),
    offer: (offer: string, event: string, where = "other") =>
      out({ name: `offer.${event}`, fields: { offer, where } }),
    purchase: (product: string, event: string, reason?: string, offer?: string) =>
      out({
        name: `purchase.${event}`,
        fields: {
          product,
          ...(reason === undefined ? {} : { reason }),
          ...(offer === undefined ? {} : { offer })
        }
      }),
    blocked: (currency: string, where = "other") =>
      out({ name: "economy.blocked", fields: { currency, sum: 0, where } })
  }) as unknown as TrackCreators<S, Result>;
}

/**
 * Binds the typed creators to a game's schema: the event name, the field names and the values are
 * typed from it (`defineSchema` infers with `const`), so a wrong name or value does not compile. No
 * type parameter is written at a call site.
 *
 * @param _schema - The game's schema, from `defineSchema`; only its type is read.
 * @returns The creators of effect descriptors, and `record` for plain inputs.
 * @example
 * export const track = trackOf(schema); // core/analytics.ts of a game
 */
export function trackOf<S extends SchemaInput>(_schema: Schema<S>): Track<S> {
  const record = creatorsOf<S, TrackInput>(input => input);
  return Object.assign(
    creatorsOf<S, ReturnType<typeof trackEffect>>(input => trackEffect(input)),
    { record }
  );
}

/**
 * @file game plugin — `createApi`: composes the module factories into `app.analytics`. The contract
 * of each member is on `Api` in `types.ts`. Every method runs through `guard`, returns at once and
 * does nothing before `start` ran with a project; `receipts` stays a no-op until build stage 7.
 */
import { blown } from "./guard/api";
import { createKit, createScope } from "./kit";
import type { Api, GameContext, Status } from "./types";

/**
 * The status while nothing can be read: nothing collected, no player.
 *
 * @returns The neutral status.
 */
function neutralStatus(): Status {
  // oxlint-disable-next-line unicorn/no-null -- `Status.player` is `null` while no id is shown (spec 04)
  return { collecting: false, fuse: false, queued: 0, dropped: 0, clock: "device", player: null };
}

/**
 * Builds `app.analytics`.
 *
 * @param ctx - The plugin context.
 * @returns The API of the plugin.
 */
export function createApi(ctx: GameContext): Api {
  const scope = createScope(ctx);
  const kit = createKit(scope);
  const { state } = scope;
  const { wrap, read } = kit.guard;

  const track = wrap("track", (input: Parameters<Api["track"]>[0]) => {
    if (state.started) kit.records.track(input);
  });
  const flush = wrap("flush", () => {
    if (!state.started) return;
    kit.sessions.announce();
    kit.transport.flush();
  });
  const mailto = wrap("support", () => (state.started ? kit.support.mailto() : ""));

  return {
    track: input => {
      track(input);
    },
    flush: () => {
      flush();
    },
    status: () =>
      read(
        "status",
        (): Status => ({
          collecting: state.on,
          fuse: blown(state),
          queued: state.queue.length,
          dropped: state.dropped,
          clock: state.clock?.source ?? "device",
          // oxlint-disable-next-line unicorn/no-null -- `Status.player` is `null` while consent is off (spec 04)
          player: state.consent && state.player !== undefined ? state.player : null
        }),
        neutralStatus
      ),
    receipts: {
      check: () => {
        // stage 7: the server's verdict on a store purchase
      }
    },
    support: { mailto: () => mailto() ?? "" }
  };
}

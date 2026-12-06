/**
 * @file game plugin — `createApi`: composes the module factories into `app.analytics`. The contract
 * of each member is on `Api` in `types.ts`. Every method runs through `guard`, returns at once and
 * does nothing before `start` ran with a project, except `receipts.check`, which still owes its one
 * `analytics:receipt` (`"unverified"`), and `forget`, whose local part runs at any time.
 */
import { blown } from "./fuse";
import { createKit, createScope } from "./kit";
import { noop } from "./store";
import type { Api, GameContext, State, Status } from "./types";

/**
 * The status while nothing can be read: nothing collected, no player.
 *
 * @returns The neutral status.
 */
function neutralStatus(): Status {
  return {
    collecting: false,
    fuse: false,
    queued: 0,
    dropped: 0,
    clock: "device",
    // oxlint-disable-next-line unicorn/no-null -- `Status.player` is `null` while no id is shown (spec 04)
    player: null,
    forget: "none"
  };
}

/**
 * The player id `status()` shows: the id of this run while consent is on, else `null`.
 *
 * @param state - The plugin state.
 * @returns The id, or `null`.
 */
function shownPlayer(state: State): string | null {
  const { player } = state.identity;
  // oxlint-disable-next-line unicorn/no-null -- `Status.player` is `null` while consent is off (spec 04)
  return state.core.consent && player !== undefined ? player : null;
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
    if (state.core.started) kit.records.track(input);
  });
  const flush = wrap("flush", () => {
    if (!state.core.started) return;
    kit.sessions.announce();
    kit.transport.flush();
  });
  const mailto = wrap("support", () => (state.core.started ? kit.support.mailto() : ""));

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
          collecting: state.core.on,
          fuse: blown(state),
          queued: state.transport.queue.length,
          dropped: state.core.dropped,
          clock: kit.clock.source(),
          player: shownPlayer(state),
          forget: state.forget.forget === undefined ? "none" : "pending"
        }),
        neutralStatus
      ),
    // `read`, not `wrap`: after the fuse the call still owes its one event.
    receipts: {
      check: input => {
        read(
          "receipts",
          () => {
            kit.receipts.check(input);
          },
          noop
        );
      }
    },
    support: { mailto: () => mailto() ?? "" },
    // `read`, not `wrap`: its local part is not skipped by a blown fuse; only sending is.
    forget: () => {
      read(
        "forget",
        () => {
          kit.forget.request();
        },
        noop
      );
    }
  };
}

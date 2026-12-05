/**
 * @file game plugin — `createApi`: composes the module factories into `app.analytics`. The contract
 * of each member is on `Api` in `types.ts`.
 *
 * Skeleton: hard rule 1 holds in every build state, so each method is a no-op that returns its
 * neutral value and no module factory is called yet. Build stage 3 switches on `records`,
 * `transport`, `identity` and `support`; stage 7 switches on `receipts`.
 */
import type { Api, GameContext, Status } from "./types";

/**
 * Builds `app.analytics`.
 *
 * @param _ctx - The plugin context.
 * @returns The API of the plugin.
 */
export function createApi(_ctx: GameContext): Api {
  return {
    track: () => {
      // no-op until build stage 3
    },
    flush: () => {
      // no-op until build stage 3
    },
    status: (): Status => ({
      collecting: false,
      fuse: false,
      queued: 0,
      dropped: 0,
      clock: "device",
      // oxlint-disable-next-line unicorn/no-null -- `Status.player` is `null` while no id exists (spec 04)
      player: null
    }),
    receipts: {
      check: () => {
        // no-op until build stage 7
      }
    },
    support: { mailto: () => "" }
  };
}

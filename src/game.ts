/**
 * @file Entry `@moku-labs/analytics/game`: the analytics plugin of a game on `@moku-labs/game`,
 * `trackOf` and `chaos`. Each name is documented at its declaration. It imports nothing of the
 * server plugin and no `node:*`.
 */
export { analyticsPlugin } from "./plugins/game";
export { trackOf } from "./plugins/game/effect";
export { chaos } from "./plugins/game/seams";
export type { ChaosKind, StateReader } from "./plugins/game/types";

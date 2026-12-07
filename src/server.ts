/**
 * @file Entry `@moku-labs/analytics/server`: the analytics plugin of a worker app on
 * `@moku-labs/worker`, its endpoint lists and crons. Each name is documented at its declaration.
 * It imports nothing of the game plugin and no `node:*`.
 */
export { analyticsPlugin } from "./plugins/server";
export {
  crons,
  gameEndpoints,
  readEndpoints,
  scheduledEndpoints
} from "./plugins/server/endpoints";

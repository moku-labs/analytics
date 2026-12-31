/**
 * Very Complex tier: the analytics collector of a game. Emits `analytics:time`,
 * `analytics:receipt` and `analytics:forgotten`.
 *
 * @see README.md
 */
import type { RegisterFunction } from "@moku-labs/core";
import {
  createPlugin,
  flowPlugin,
  lifecyclePlugin,
  modelPlugin,
  timePlugin
} from "@moku-labs/game";
import { emptySchema } from "../../protocol";
import { createApi } from "./api-root";
import { defaultBackgroundSeconds } from "./calendar";
import { createHooks, start, stop } from "./lifecycle";
import { defaultTransport, realSeams } from "./seams";
import { createState } from "./state";
import type { Config, ForgottenEvent, ReceiptEvent, TimeEvent } from "./types";

const defaultConfig: Config = {
  project: "",
  endpoint: "",
  key: "",
  timeKey: "",
  version: "0",
  build: 0,
  commit: "",
  schema: emptySchema,
  transport: defaultTransport,
  sessions: { backgroundSeconds: defaultBackgroundSeconds },
  seams: realSeams,
  context: {}
};

/**
 * The analytics plugin for a game on `@moku-labs/game`: telemetry, errors, sessions, logs, the
 * verified server time, purchase-receipt checks and the deletion of the player's data. No method
 * throws, none waits on the network. Emits `analytics:time`, `analytics:receipt` and
 * `analytics:forgotten`.
 *
 * @see README.md
 * @example
 * createApp({ plugins: [analyticsPlugin], pluginConfigs: { analytics: { project: "mm", key: "k3y", schema } } });
 */
export const analyticsPlugin = createPlugin("analytics", {
  // lifecyclePlugin: types the hook "lifecycle:changed"; `reasons()` is read when a session begins.
  depends: [flowPlugin, lifecyclePlugin, modelPlugin, timePlugin],
  config: defaultConfig,
  createState,
  // `register` is typed because the plugin depends on plugins that declare events and declares its own (house-style §1).
  events: (register: RegisterFunction) => ({
    "analytics:time": register<TimeEvent>("A verified time sample or a change of the time source."),
    "analytics:receipt": register<ReceiptEvent>("The server's verdict on a store purchase."),
    "analytics:forgotten": register<ForgottenEvent>(
      "How a request to delete the player's data ended."
    )
  }),
  api: ctx => createApi(ctx),
  hooks: createHooks,
  // @no-resource-check — onStart registers page listeners, the log sink and the frame hook; onStop removes them (spec/06)
  onStart: start,
  onStop: stop
});

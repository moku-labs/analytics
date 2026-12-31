/**
 * Very Complex tier: ingest, storage, metrics, issues and the read API of Moku Analytics on a
 * Cloudflare worker app. Emits no events.
 *
 * @see README.md
 */
import { createPlugin, d1Plugin } from "@moku-labs/worker";
import { createApi } from "./api-root";
import { subrequests } from "./bounds";
import { createState } from "./state";
import type { Config } from "./types";

const defaultConfig: Config = {
  shared: "",
  bucket: "",
  rateLimit: "",
  projects: {},
  subrequests,
  crashesMeasured: false
};

/**
 * The analytics plugin for a worker app on `@moku-labs/worker`.
 *
 * @example
 * createApp({ plugins: [d1Plugin, analyticsPlugin], pluginConfigs: { analytics: { shared: "shared", projects } } });
 */
export const analyticsPlugin = createPlugin("analytics", {
  depends: [d1Plugin],
  config: defaultConfig,
  createState,
  api: createApi
});

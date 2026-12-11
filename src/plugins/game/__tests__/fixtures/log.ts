/**
 * @file A real log of `@moku-labs/common` outside an app, so a test sends an entry through the
 * logger the engine uses and not through a copy of what it writes.
 */
import type { LogApi } from "@moku-labs/common/browser";
import { logPlugin } from "@moku-labs/common/browser";

/**
 * Builds the log api of `logPlugin` over its own fresh state, in test mode (no console sink).
 *
 * @returns The log.
 * @example
 * const log = realLog();
 * log.addSink(createLogSink(scope, kit));
 * log.error("ui:root-failed", { root: "hud" }, new Error("boom"));
 */
export function realLog(): LogApi {
  const { createState, api } = logPlugin.spec;
  if (createState === undefined || api === undefined) throw new Error("logPlugin has no api");
  const config = { mode: "test" as const };
  const state = createState({ config } as never);
  return api({ config, state } as never) as LogApi;
}

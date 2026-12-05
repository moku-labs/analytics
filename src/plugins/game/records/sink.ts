/**
 * @file game plugin — the log sink of `records`: warn and above become `log.<event>` records with
 * only the fields `schema.log` allows; an entry the schema does not know is `log.unknown` with its
 * level and no fields. Until `@moku-labs/common` can remove a sink (request C-1) it stays registered
 * and checks `state.on`. The plugin's own entries (`analytics:*`) are never taken.
 */
import type { LogSink } from "@moku-labs/common/browser";
import type { FieldValue } from "../../../protocol";
import type { Kit } from "../kit";
import { isObject } from "../store";
import type { Scope } from "../types";

/**
 * Builds the log sink that `onStart` adds with `ctx.log.addSink`.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @returns The sink; its `write` never throws.
 */
export function createLogSink(scope: Scope, kit: Kit): LogSink {
  const { state, config } = scope;
  const write = kit.guard.wrap("log", (entry: Parameters<LogSink["write"]>[0]) => {
    if (!state.on || (entry.level !== "warn" && entry.level !== "error")) return;
    if (entry.event.startsWith("analytics:")) return;
    const name = `log.${entry.event}`;
    if (!config.schema.names.includes(name) || name === "log.unknown") {
      kit.records.add("log.unknown", entry.level, "log", {});
      return;
    }
    const fields = isObject(entry.data) ? (entry.data as { [field: string]: FieldValue }) : {};
    kit.records.add(name, entry.level, "log", fields);
  });
  return {
    write: entry => {
      write(entry);
    }
  };
}

/**
 * @file game plugin — the log sink of `records`: warn and above become `log.<event>` records with
 * only the fields `schema.log` allows; an entry the schema does not know is `log.unknown` with its
 * level and no fields. Until `@moku-labs/common` can remove a sink (request C-1) it stays registered
 * and checks `state.core.on`. The plugin's own entries (`analytics:*`) are never taken. The level is
 * checked before the guard, so a debug or info line costs one comparison.
 */
import type { LogSink } from "@moku-labs/common/browser";
import type { FieldValue } from "../../../protocol";
import type { Kit } from "../kit";
import { ownLogPrefix, unknownLogName } from "../prefix";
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

  // The schema is frozen config: its names are looked up as a set built once.
  const names: ReadonlySet<string> = new Set(config.schema.names);
  const write = kit.guard.wrap("log", (entry: Parameters<LogSink["write"]>[0]) => {
    // Never the plugin's own entries.
    if (!state.core.on || entry.event.startsWith(ownLogPrefix)) return;

    // An entry the schema does not know becomes `log.unknown`, with its level and no fields.
    const name = `log.${entry.event}`;
    if (!names.has(name) || name === unknownLogName) {
      kit.records.add(unknownLogName, entry.level, "log", {});
      return;
    }

    // A known entry keeps the fields of its data.
    const fields = isObject(entry.data) ? (entry.data as { [field: string]: FieldValue }) : {};
    kit.records.add(name, entry.level, "log", fields);
  });
  return {
    write: entry => {
      // Take only warnings and errors: the other levels never enter the guard.
      const level = entry?.level;
      if (level === "warn" || level === "error") write(entry);
    }
  };
}

/**
 * @file game plugin — the log sink of `records`: warn and above become `log.<event>` records with
 * only the fields `schema.log` allows; an entry the schema does not know is `log.unknown` with its
 * level and its `event` when that is the name of a log event, never its data, at most 5 records of
 * one event a session. Until `@moku-labs/common` can remove a sink (request C-1) it stays registered
 * and checks `state.core.on`. The plugin's own entries (`analytics:*`) are never taken. The level is
 * checked before the guard, so a debug or info line costs one comparison. Every warning goes to
 * `gpu.seen` first, also before a session is open: the engine's `renderer:gpu-lost-before` decides
 * the late record of a lost GPU.
 */
import type { LogSink } from "@moku-labs/common/browser";
import type { FieldValue } from "../../../protocol";
import { logEventPattern } from "../../../protocol/families";
import type { Kit } from "../kit";
import { ownLogPrefix, unknownLogName } from "../prefix";
import { isObject } from "../store";
import type { Scope, State } from "../types";

/** The most `log.unknown` records of one event a session; the entries past them are not recorded. */
const unknownLogPerSession = 5;

/**
 * The most distinct events counted a session: an entry of a further event is recorded without
 * `event` and shares the count of the entries with no usable event. Bounds the map of the counts.
 */
const unknownLogEvents = 32;

/** The count key of the entries with no usable event. */
const noEvent = "";

/**
 * The count key of an unknown log entry this session: its event when it is the name of a log event
 * and the counts have room for it, else the shared key of the entries with no usable event.
 *
 * @param counts - The counts of this session.
 * @param event - The entry's event.
 * @returns The key, `""` for no event.
 */
function countKeyOf(counts: ReadonlyMap<string, number>, event: string): string {
  if (!logEventPattern.test(event)) return noEvent;
  const isCounted = counts.has(event);
  const named = counts.size - (counts.has(noEvent) ? 1 : 0);
  return isCounted || named < unknownLogEvents ? event : noEvent;
}

/**
 * Takes one unknown log entry into the counts of the open session: the counts start again in a new
 * session.
 *
 * @param state - The plugin state.
 * @param event - The entry's event.
 * @returns The `event` field to record, `""` for none; `undefined` when the event had its records.
 */
function takeUnknown(state: State, event: string): string | undefined {
  // The counts belong to one session: a new one starts them again.
  const session = state.sessions.session?.id ?? "";
  const logs = state.records.unknownLogs;
  if (logs.session !== session) {
    logs.session = session;
    logs.counts.clear();
  }

  // At most 5 records of one key; the entries past them are not recorded and not counted as lost.
  const key = countKeyOf(logs.counts, event);
  const taken = logs.counts.get(key) ?? 0;
  if (taken >= unknownLogPerSession) return undefined;
  logs.counts.set(key, taken + 1);
  return key;
}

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
    // The engine's word on a lost GPU of the last run counts before a session is open.
    kit.gpu.seen(entry);

    // Never the plugin's own entries.
    if (!state.core.on || entry.event.startsWith(ownLogPrefix)) return;

    // An entry the schema does not know becomes `log.unknown`, with its level and its event.
    const name = `log.${entry.event}`;
    if (!names.has(name) || name === unknownLogName) {
      const event = takeUnknown(state, entry.event);
      if (event === undefined) return;
      kit.records.add(unknownLogName, entry.level, "log", event === noEvent ? {} : { event });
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

/**
 * @file The quality counters with no packet row (`packets.duplicate`, `packets.quarantined` over the
 * cap, `packets.counted`): kept in the isolate's state and written only inside the batch of an
 * accepted packet, so a repeat, a refusal or a flood of junk writes nothing by itself. A counter in
 * an isolate that dies is lost; the read API says these three are lower bounds.
 */
import type { State } from "../types";

/**
 * Adds one to a pending counter of a project's day.
 *
 * @param state - The plugin state.
 * @param project - The project id.
 * @param day - The server day.
 * @param name - The counter, such as `packets.duplicate`.
 * @example
 * addPending(ctx.state, "mm7k2", "2026-12-05", "packets.duplicate");
 */
export function addPending(state: State, project: string, day: string, name: string): void {
  const counters = state.pending.get(project) ?? {};
  const key = `${day} ${name}`;
  counters[key] = (counters[key] ?? 0) + 1;
  state.pending.set(project, counters);
}

/**
 * A copy of the pending counters of a project, or `undefined` when there are none.
 *
 * @param state - The plugin state.
 * @param project - The project id.
 * @returns The counters as `"day name" -> value`.
 * @example
 * const riding = pendingOf(ctx.state, "mm7k2"); // { "2026-12-05 packets.duplicate": 3 }
 */
export function pendingOf(state: State, project: string): Record<string, number> | undefined {
  const counters = state.pending.get(project);
  return counters && Object.keys(counters).length > 0 ? { ...counters } : undefined;
}

/**
 * Takes the counters that rode on a written batch out of the pending ones; counters added while
 * the batch ran stay.
 *
 * @param state - The plugin state.
 * @param project - The project id.
 * @param written - The counters the batch wrote.
 * @example
 * settlePending(ctx.state, "mm7k2", riding);
 */
export function settlePending(
  state: State,
  project: string,
  written: Readonly<Record<string, number>>
): void {
  const counters = state.pending.get(project) ?? {};
  for (const [key, value] of Object.entries(written)) {
    const left = (counters[key] ?? 0) - value;
    if (left > 0) counters[key] = left;
    else delete counters[key];
  }
  if (Object.keys(counters).length === 0) state.pending.delete(project);
}

/**
 * The upsert of the pending counters into `counters`, gated like the player statements on the
 * packet row this very request wrote.
 *
 * @param database - The game database.
 * @param counters - The counters as `"day name" -> value`.
 * @param gate - The gate's SQL.
 * @param gateValues - The gate's values.
 * @returns The statement.
 * @example
 * statements.push(pendingStatement(database, riding, gate, gateOf(facts)));
 */
export function pendingStatement(
  database: D1Database,
  counters: Readonly<Record<string, number>>,
  gate: string,
  gateValues: readonly (string | number)[]
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO counters (day, name, value) SELECT substr(key, 1, 10), substr(key, 12), value FROM json_each(?) WHERE ${gate} ON CONFLICT (day, name) DO UPDATE SET value = value + excluded.value`
    )
    .bind(JSON.stringify(counters), ...gateValues);
}

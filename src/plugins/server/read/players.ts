/**
 * @file The `players` group of the read API (spec 04, build stage 6): unique players of a range
 * behind the isolate's `uniqueRows` brake, and the three methods that reach one player by the exact
 * id, given in a `POST` body only. The audit row holds a hash of the id, never the id.
 */
import { dayOf } from "../calendar";
import {
  deletePlayer,
  exportPlayer,
  getPlayer,
  isTooLong,
  uniquePlayers,
  uniqueRowsOf
} from "../players/api";
import type {
  PlayerDeletion,
  PlayerExport,
  PlayerIdInput,
  PlayerInput,
  PlayerView,
  ReadResult,
  ServerContext,
  UniqueAnswer,
  UniqueQuery
} from "../types";
import { ok, type ReadScope, refused } from "./guard";

/**
 * `players.unique`: `400` `range` for a range over 31 days; then the rows it will read are added
 * to the isolate's count of the day for the project, and past `limits.uniqueRows` it answers `503`
 * `stale` without reading `player_days`. A count already past the limit reads nothing at all.
 *
 * @param ctx - The plugin context (its `state.uniqueRead`).
 * @param query - The checked query.
 * @param scope - The game database and the project row.
 * @returns The answer.
 * @example
 * await uniqueOf(ctx, { project: "mm7k2", from: "2026-12-03", to: "2026-12-05" }, scope); // { ok: true, value: { estimated: false, rows: [ … ] } }
 */
export async function uniqueOf(
  ctx: ServerContext,
  query: UniqueQuery,
  scope: ReadScope
): Promise<ReadResult<UniqueAnswer>> {
  if (isTooLong(query.from, query.to)) return refused(400, "range");
  const today = dayOf(Date.now());
  const limit = scope.found.row.limits.uniqueRows;
  const held = ctx.state.uniqueRead.get(query.project);
  const count = held?.day === today ? held : { day: today, rows: 0 };
  if (count.rows >= limit) return refused(503, "stale");
  count.rows += await uniqueRowsOf(scope.database, query);
  ctx.state.uniqueRead.set(query.project, count);
  if (count.rows > limit) return refused(503, "stale");
  return ok(await uniquePlayers(scope.database, query));
}

/**
 * `players.get`: the player row and the held days; `404` for an id with no `players` row, or with
 * a `forget` row (a deletion the player asked for still runs, delta spec A5).
 *
 * @param input - The project and the exact id.
 * @param scope - The game database.
 * @returns The player.
 * @example
 * await playerOf({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { firstDay: "2026-11-02", … } }
 */
export async function playerOf(
  input: PlayerIdInput,
  scope: ReadScope
): Promise<ReadResult<PlayerView>> {
  const player = await getPlayer(scope.database, input.id);
  return player ? ok(player) : refused(404, "not-found");
}

/**
 * `players.export`: one call of what is held; `404` for an unknown id or one with a `forget` row,
 * `400` for a bad cursor.
 *
 * @param input - The project, the exact id and the cursor.
 * @param scope - The game database.
 * @returns The part.
 * @example
 * await exportOf({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { player, days, packets, issues: [], more: true, cursor: "50005" } }
 */
export async function exportOf(
  input: PlayerInput,
  scope: ReadScope
): Promise<ReadResult<PlayerExport>> {
  const part = await exportPlayer(scope.database, input.id, input.cursor);
  if (part === "bad-cursor") return refused(400, "bad-input");
  return part ? ok(part) : refused(404, "not-found");
}

/**
 * `players.delete`: one batch; `404` for an id with neither a `players` nor a `forget` row, `400`
 * for a bad cursor. With `hotDays` above 32 its last call leaves a `forget` row, so the sweep
 * finishes packets older than `player_days` (delta spec A5).
 *
 * @param input - The project, the exact id and the cursor.
 * @param scope - The game database.
 * @returns What this call deleted.
 * @example
 * await deleteOf({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false } }
 */
export async function deleteOf(
  input: PlayerInput,
  scope: ReadScope
): Promise<ReadResult<PlayerDeletion>> {
  const part = await deletePlayer(
    scope.database,
    input.id,
    dayOf(Date.now()),
    input.cursor,
    scope.found.row.retention.hotDays
  );
  if (part === "bad-cursor") return refused(400, "bad-input");
  return part ? ok(part) : refused(404, "not-found");
}

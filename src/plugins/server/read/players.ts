/**
 * @file The `players` group of the read API (spec 04, build stage 6): unique players of a range
 * behind the isolate's `uniqueRows` brake, and three of the four methods that reach one player by
 * the exact id (the fourth, `players.history`, is `./history`), given in a `POST` body only. The
 * audit row holds a hash of the id, never the id. The players module is injected from
 * `api-root.ts`.
 */
import { dayOf } from "../calendar";
import type {
  PlayerDeletion,
  PlayerExport,
  PlayersModule,
  PlayerView,
  ReadResult,
  ServerContext,
  UniqueAnswer,
  UniqueQuery
} from "../types";
import { uniqueWithoutCrashes } from "./crashes";
import { ok, type ReadScope, refused } from "./guard";
import type { PlayerIdInput, PlayerInput } from "./types";

/**
 * `players.unique`: `400` `range` for a range over 31 days; a query filtered by `crashed` while the
 * deployment does not measure crashes is answered then, with no value and no read of the game
 * database (`uniqueWithoutCrashes`). For any other the rows it will read are added
 * to the isolate's count of the day for the project, and past `limits.uniqueRows` it answers `503`
 * `stale` without reading `player_days`. A count already past the limit reads nothing at all.
 *
 * @param ctx - The plugin context (its `state.uniqueRead` and `config.crashesMeasured`).
 * @param players - The players module.
 * @param query - The checked query.
 * @param scope - The game database and the project row.
 * @returns The answer.
 */
export async function uniqueOf(
  ctx: ServerContext,
  players: PlayersModule,
  query: UniqueQuery,
  scope: ReadScope
): Promise<ReadResult<UniqueAnswer>> {
  if (players.isTooLong(query.from, query.to)) return refused(400, "range");
  if (query.filters?.crashed && !ctx.config.crashesMeasured) return ok(uniqueWithoutCrashes(query));

  // The brake: count the rows this query will read before it runs.
  const today = dayOf(Date.now());
  const limit = scope.found.row.limits.uniqueRows;
  const held = ctx.state.uniqueRead.get(query.project);
  const count = held?.day === today ? held : { day: today, rows: 0 };
  if (count.rows >= limit) return refused(503, "stale");
  count.rows += await players.uniqueRows(scope.database, query);
  ctx.state.uniqueRead.set(query.project, count);
  if (count.rows > limit) return refused(503, "stale");
  return ok(await players.unique(scope.database, query));
}

/**
 * `players.get`: the player row, the held days and the calendar of the played days (read on the
 * 33 days around today's server day); `404` for an id with no `players` row, or with a `forget`
 * row (a deletion the player asked for still runs, delta spec A5).
 *
 * @param players - The players module.
 * @param input - The project and the exact id.
 * @param scope - The game database.
 * @returns The player.
 * @example
 * await playerOf(players, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { firstDay: "2026-11-02", …, calendar: [ … ] } }
 */
export async function playerOf(
  players: PlayersModule,
  input: PlayerIdInput,
  scope: ReadScope
): Promise<ReadResult<PlayerView>> {
  const player = await players.get(scope.database, input.id, dayOf(Date.now()));
  return player ? ok(player) : refused(404, "not-found");
}

/**
 * `players.export`: one call of what is held, the calendar on every call; `404` for an unknown id
 * or one with a `forget` row, `400` for a bad cursor.
 *
 * @param players - The players module.
 * @param input - The project, the exact id and the cursor.
 * @param scope - The game database.
 * @returns The part.
 * @example
 * await exportOf(players, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { player, days, calendar, packets, issues: [], more: true, cursor: "50005" } }
 */
export async function exportOf(
  players: PlayersModule,
  input: PlayerInput,
  scope: ReadScope
): Promise<ReadResult<PlayerExport>> {
  const part = await players.export(scope.database, input.id, dayOf(Date.now()), input.cursor);
  if (part === "bad-cursor") return refused(400, "bad-input");
  return part ? ok(part) : refused(404, "not-found");
}

/**
 * `players.delete`: one batch; `404` for an id with neither a `players` nor a `forget` row, `400`
 * for a bad cursor. With `hotDays` above 32 its last call leaves a `forget` row, so the sweep
 * finishes packets older than `player_days` (delta spec A5).
 *
 * @param players - The players module.
 * @param input - The project, the exact id and the cursor.
 * @param scope - The game database.
 * @returns What this call deleted.
 * @example
 * await deleteOf(players, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false } }
 */
export async function deleteOf(
  players: PlayersModule,
  input: PlayerInput,
  scope: ReadScope
): Promise<ReadResult<PlayerDeletion>> {
  const part = await players.delete(
    scope.database,
    input.id,
    dayOf(Date.now()),
    input.cursor,
    scope.found.row.retention.hotDays
  );
  if (part === "bad-cursor") return refused(400, "bad-input");
  return part ? ok(part) : refused(404, "not-found");
}

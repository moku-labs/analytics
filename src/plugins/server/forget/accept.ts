/**
 * @file The request of a deletion asked by a game (delta spec A1, A2): the layers of ingest in their
 * order (no packet budget step: a closed packet day does not refuse a forget), then one batch that
 * inserts the `forget` row under the day's cap, counts it and deletes the `players` row, and an
 * answer that is the same for a known and an unknown id.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { addDeleteRows, playerDaysKept, requestsName } from "../bounds";
import { dayOf } from "../calendar";
import { answerJson, hoursToMidnight, overRateLimit, readCapped, signedByProject } from "../http";
import { rowsOf } from "../sql";
import { receivedAt } from "../state";
import type { CachedProject, ProjectsModule, ServerContext } from "../types";
import { forgetBodyBytes, keptDays, placeholders, requestCap } from "./sql";

/** A player id: 16 random bytes as 22 base64url characters. */
const playerPattern = /^[\w-]{22}$/;

/**
 * A request that passed every layer.
 *
 * @example
 * const passed: ForgetPassed = { found, player: "Qm3x0c1bq7yJfT2aV9dKzA", now: 1796472000000, day: "2026-12-05", cap: 666 };
 */
export type ForgetPassed = {
  /** The cached project row. */
  found: CachedProject;
  /** The exact player id. */
  player: string;
  /** Server time, ms. */
  now: number;
  /** Server UTC day. */
  day: string;
  /** Requests the project takes today. */
  cap: number;
};

/**
 * The player id of a body that is `{ v: 1, player }` with nothing else, or `undefined`.
 *
 * @param bytes - The body.
 * @returns The id.
 */
function playerOf(bytes: Uint8Array): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return;
  const keys = Object.keys(value).toSorted();
  const hasOnlyVAndPlayer = keys.length === 2 && keys[0] === "player" && keys[1] === "v";
  if (!hasOnlyVAndPlayer) return;
  const { v, player } = value as { v: unknown; player: unknown };
  const isPlayerBody = v === 1 && typeof player === "string" && playerPattern.test(player);
  return isPlayerBody ? player : undefined;
}

/**
 * The answer of a request that is not taken now: ask again after `quietHours`.
 *
 * @param quietHours - Whole hours to wait, at least 1.
 * @returns The answer.
 * @example
 * notTaken(hoursToMidnight(Date.now())); // 200 { taken: false, quietHours: 14 }
 */
export function notTaken(quietHours: number): Response {
  return answerJson(200, { taken: false, quietHours });
}

/**
 * The forget requests taken on a day, by one point read of `counters`.
 *
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param project - The project id of the path.
 * @param day - Server UTC day.
 * @returns The requests counted, 0 with no counter row.
 */
async function requestsToday(
  projects: ProjectsModule,
  env: WorkerEnv,
  project: string,
  day: string
): Promise<number> {
  const used = await projects
    .db(project)
    .first<{ value: number }>(
      env,
      "SELECT value FROM counters WHERE day = ? AND name = ?",
      day,
      requestsName
    );
  return used?.value ?? 0;
}

/**
 * The layers of a forget request, each refusing with nothing written: the body under 256 bytes,
 * the project, the signature, the rate limit (the binding of ingest), the body's shape, then the
 * fast refusal of a day whose requests are used up (one point read of `counters`).
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param request - The request.
 * @param project - The project id of the path.
 * @returns The refusal, or what passed.
 */
export async function forgetLayers(
  ctx: ServerContext,
  projects: ProjectsModule,
  env: WorkerEnv,
  request: Request,
  project: string
): Promise<ForgetPassed | { refused: Response }> {
  // Refuse a body over the cap, an unknown or paused project, and a bad signature.
  const bytes = await readCapped(request, forgetBodyBytes);
  if (!bytes) return { refused: answerJson(413, { error: "too-large" }) };
  const found = await projects.lookup(env, project);
  if (!found || found.row.status === "paused") {
    return { refused: answerJson(404, { error: "unknown-project" }) };
  }
  const sig = new URL(request.url).searchParams.get("sig") ?? "";
  if (!(await signedByProject(bytes, sig, found.row.keys))) {
    return { refused: answerJson(401, { error: "bad-signature" }) };
  }

  // Refuse a request over the rate limit, or a body of the wrong shape.
  if (await overRateLimit(env, ctx.config.rateLimit, project, request)) {
    return { refused: answerJson(429, {}) };
  }
  const player = playerOf(bytes);
  if (!player) return { refused: answerJson(400, { error: "bad-input" }) };

  // Refuse a day whose requests are used up.
  const now = receivedAt(ctx.state);
  const day = dayOf(now);
  const cap = requestCap(found.row.budget);
  const used = await requestsToday(projects, env, project, day);
  if (used >= cap) return { refused: notTaken(hoursToMidnight(now)) };

  return { found, player, now, day, cap };
}

/**
 * The test of an id the server holds: a `players` row, or a `player_days` row on one of the 33
 * days (the 25-month delete removes the `players` row of a player who may still be active). Point
 * lookups by the keys. For a game that keeps packets longer than `player_days` (`hotDays` above
 * 32) it is `1`: such a game can hold packets of an id that has neither row.
 *
 * @param hotDays - The project's `hotDays`.
 * @param day - Server UTC day: the 33 days are counted from it.
 * @returns The SQL, over `?1` (the id) and `?4` on (the days), and the days to bind.
 */
function knownOf(hotDays: number, day: string): { sql: string; days: string[] } {
  if (hotDays > playerDaysKept) return { sql: "1", days: [] };
  const days = keptDays(day);
  return {
    sql: `(EXISTS (SELECT 1 FROM players WHERE player = ?1) OR EXISTS (SELECT 1 FROM player_days WHERE day IN (${placeholders(4, days.length)}) AND player = ?1))`,
    days
  };
}

/**
 * The batch of a request (delta spec A2): insert the `forget` row when the id is known and the
 * cap holds, count it in the same batch, delete the `players` row only with a `forget` row that
 * will finish the work, and read whether the row exists and whether the id is known.
 *
 * @param database - The game database.
 * @param passed - The request that passed the layers.
 * @returns The four statements.
 */
function requestStatements(database: D1Database, passed: ForgetPassed): D1PreparedStatement[] {
  const { player, day, cap, found } = passed;
  const known = knownOf(found.row.retention.hotDays, day);
  const values = [player, day, cap, ...known.days];
  return [
    database
      .prepare(
        `INSERT OR IGNORE INTO forget (player, day, pass) SELECT ?1, ?2, 0 WHERE ${known.sql} AND COALESCE((SELECT value FROM counters WHERE day = ?2 AND name = '${requestsName}'), 0) < ?3`
      )
      .bind(...values),
    database
      .prepare(
        `INSERT INTO counters (day, name, value) SELECT ?, '${requestsName}', 1 WHERE changes() > 0 ON CONFLICT (day, name) DO UPDATE SET value = value + 1`
      )
      .bind(day),
    database
      .prepare(
        "DELETE FROM players WHERE player = ?1 AND EXISTS (SELECT 1 FROM forget WHERE player = ?1)"
      )
      .bind(player),
    // `known` matters only when no row exists and the cap is reached: under the cap a known id
    // has its row by now, so the lookups of `<known>` run only for a request the cap stopped.
    database
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM forget WHERE player = ?1) AS pending,
           CASE WHEN EXISTS (SELECT 1 FROM forget WHERE player = ?1) THEN 0
             WHEN COALESCE((SELECT value FROM counters WHERE day = ?2 AND name = '${requestsName}'), 0) < ?3 THEN 0
             ELSE ${known.sql} END AS known`
      )
      .bind(...values)
  ];
}

/**
 * Takes a request that passed the layers: the batch, then `deletes.rows` when it wrote, then the
 * answer. `started` is true when the batch inserted the `forget` row, so a run is worth starting.
 *
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param passed - The request that passed the layers.
 * @returns The answer and whether a run should start.
 */
export async function takeRequest(
  projects: ProjectsModule,
  env: WorkerEnv,
  passed: ForgetPassed
): Promise<{ answer: Response; started: boolean }> {
  // Take the request in one batch.
  const database = projects.db(passed.found.row.project);
  const raw = database.prepare(env);
  const results = await database.batch(env, requestStatements(raw, passed));

  // Count the rows the batch wrote against the day's delete rows.
  const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
  if (written > 0) await addDeleteRows(raw, passed.day, written).run();

  // Answer: taken, or not taken when the id is known and the cap stopped it.
  const [read] = rowsOf<{ pending: number; known: number }>(results[3]);
  const started = (results[0]?.meta.changes ?? 0) > 0;
  if (read?.pending !== 1 && read?.known === 1) {
    return { answer: notTaken(hoursToMidnight(passed.now)), started };
  }
  return { answer: answerJson(200, { taken: true }), started };
}

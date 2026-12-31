/**
 * @file The `projects` group of the read API (build stage 6): the "All games" cards, one project,
 * and the set-methods, each one `UPDATE` or `INSERT` of the shared database that drops the
 * isolate's cache entry (other isolates follow within 60 s). A set-method that changes nothing
 * writes no row.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { base64url, schemaData, schemaFrom, schemaProblems } from "../../../protocol";
import { controlOf, stepOf } from "../budget";
import { dayFraction, dayOf } from "../calendar";
import { rowsOf, usedOf } from "../sql";
import { isSmall, none } from "../suppress";
import type { Config, ProjectKey, ProjectRow, ProjectsModule, ServerContext } from "../types";
import { cardWithoutCrashes } from "./crashes";
import { guarded, guardedCall, ok, type ReadModules, type ReadScope, refused } from "./guard";
import {
  isBudgetInput,
  isControlInput,
  isKeyInput,
  isNothing,
  isProjectInput,
  isRetentionInput,
  isRunInput,
  isSchemaRegistration
} from "./input";
import { runQuery } from "./run";
import type { ProjectEntry, ProjectView, ReadProjectsApi, TodayCard } from "./types";

/** Calls of a `projects.list` that no card may use: the read of the shared database and the audit row. */
const reservedCalls = 2;

/**
 * Games that get a card in one `projects.list` call: the invocation's subrequests (`config.subrequests`)
 * less the read of the shared database and the audit row; each card is one `batch()` on its game's
 * database.
 *
 * @param limit - `config.subrequests`.
 * @returns The games that get a card.
 * @example
 * const withCard = entries.slice(0, cardGames(ctx.config.subrequests));
 */
export function cardGames(limit: number): number {
  return limit - reservedCalls;
}

/** Bytes of a new project key, as `project:create` makes one. */
const keyBytes = 32;

/** One row of the shared `projects` table as `projects.list` reads it. */
type ListedProject = { project: string; name: string; status: "active" | "paused"; budget: number };

/** Today's player and session cells of one game, by metric and platform. */
type TodayCell = { metric: string; platform: string; count: number; behind: number };

/** Today's first and last packet id. */
type TodayIds = { first: number | null; last: number | null };

const dayMs = 86_400_000;

/**
 * The statements of one game's card or view: today's ids, today's player and session cells, the
 * issues first seen today and the first day with raw packets.
 *
 * @param database - The game database.
 * @param today - Today, UTC.
 * @returns The four statements.
 */
function todayStatements(database: D1Database, today: string): D1PreparedStatement[] {
  return [
    database
      .prepare(
        "SELECT (SELECT first_id FROM days WHERE day = ?1) AS first, (SELECT MAX(id) FROM packets) AS last"
      )
      .bind(today),
    database
      .prepare(
        "SELECT metric, platform, SUM(count) AS count, SUM(sessions) AS behind FROM metrics WHERE day = ?1 AND metric IN ('players.active', 'players.crashed', 'sessions.count') GROUP BY metric, platform"
      )
      .bind(today),
    database
      .prepare("SELECT COUNT(*) AS n FROM issues WHERE first_day = ?1 AND status <> 'ignored'")
      .bind(today),
    database.prepare(
      "SELECT COALESCE((SELECT raw FROM days ORDER BY day DESC LIMIT 1), (SELECT MIN(day) FROM days)) AS day"
    )
  ];
}

/**
 * A player count, or `null` under the under-5 rule.
 *
 * @param cells - The cells to add up.
 * @returns The count.
 */
function playersOfCells(cells: readonly TodayCell[]): number | null {
  const behind = cells.reduce((sum, cell) => sum + cell.behind, 0);
  return isSmall(behind) ? none : cells.reduce((sum, cell) => sum + cell.count, 0);
}

/**
 * Today's card of one game from its cells and today's count.
 *
 * @param cells - Today's cells.
 * @param budget - Today's budget.
 * @param newIssues - Issues first seen today, ignored ones left out.
 * @returns The card.
 */
function cardOf(
  cells: readonly TodayCell[],
  budget: TodayCard["budget"],
  newIssues: number
): TodayCard {
  const of = (metric: string) => cells.filter(cell => cell.metric === metric);
  const active = of("players.active");
  const playersToday = playersOfCells(active);
  const crashed = of("players.crashed").reduce((sum, cell) => sum + cell.count, 0);
  const onPlatform = (platform: string) =>
    playersOfCells(active.filter(cell => cell.platform === platform));

  return {
    playersToday,
    sessionsToday: of("sessions.count").reduce((sum, cell) => sum + cell.count, 0),
    crashFreePlayers: playersToday ? 1 - crashed / playersToday : none,
    newIssues,
    budget,
    platforms: { android: onPlatform("android"), ios: onPlatform("ios"), web: onPlatform("web") }
  };
}

/**
 * Reads today's picture of one game: its card and the first day with raw packets.
 *
 * @param database - The game database.
 * @param row - The budget of the project.
 * @param row.budget - Packets a day.
 * @param now - Server time, ms.
 * @returns The card and the first raw day (`""` when the game has no day).
 */
async function todayOf(
  database: D1Database,
  row: { budget: number },
  now: number
): Promise<{ card: TodayCard; rawFrom: string }> {
  const today = dayOf(now);
  const [ids, cells, issues, raw] = await database.batch(todayStatements(database, today));
  const used = usedOf(rowsOf<TodayIds>(ids)[0]);
  const budget = { used, limit: row.budget, step: stepOf(used, row.budget, dayFraction(now)) };
  const [fresh] = rowsOf<{ n: number }>(issues);
  const [first] = rowsOf<{ day: string | null }>(raw);
  return {
    card: cardOf(rowsOf<TodayCell>(cells), budget, fresh?.n ?? 0),
    rawFrom: first?.day ?? ""
  };
}

/**
 * Every project of the shared database with today's card: one `batch()` per configured game, at
 * most `cardGames` of them; the others, and a project the config does not name, get `null`. A card
 * leaves without its crash number while `crashesMeasured` is `false`.
 *
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param now - Server time, ms.
 * @param config - `config.subrequests` and `config.crashesMeasured`.
 * @returns The entries.
 */
async function listProjects(
  projects: ProjectsModule,
  env: WorkerEnv,
  now: number,
  config: Pick<Config, "subrequests" | "crashesMeasured">
): Promise<ProjectEntry[]> {
  // Read the projects from the shared database.
  const listed = await projects
    .shared()
    .query<ListedProject>(
      env,
      "SELECT project, name, status, budget FROM projects ORDER BY project"
    );

  // Make one entry a project, with a card while the query limit has room for one.
  const entries: ProjectEntry[] = [];
  const cardLimit = cardGames(config.subrequests);
  let cards = 0;
  for (const row of listed.results) {
    const entry: ProjectEntry = { id: row.project, name: row.name, status: row.status, card: none };

    // Read today's card of a configured game, without its crash number when crashes are not measured.
    const hasRoomForCard = projects.configured(row.project) && cards < cardLimit;
    if (hasRoomForCard) {
      cards += 1;
      const { card } = await todayOf(projects.db(row.project).prepare(env), row, now);
      entry.card = config.crashesMeasured ? card : cardWithoutCrashes(card);
    }

    entries.push(entry);
  }

  return entries;
}

/**
 * One project: the cached row with its schemas, today's budget and step, `rawDays`, the app
 * identifiers (public in both stores), and the keys for admin.
 *
 * @param scope - The scope of the call.
 * @param now - Server time, ms.
 * @returns The view.
 */
async function viewOf(scope: ReadScope, now: number): Promise<ProjectView> {
  const { row, schemas } = scope.found;
  const today = dayOf(now);
  const { card, rawFrom } = await todayOf(scope.database, row, now);
  const { budget } = card;
  const rawDays = rawFrom ? Math.round((Date.parse(today) - Date.parse(rawFrom)) / dayMs) + 1 : 0;
  return {
    id: row.project,
    name: row.name,
    status: row.status,
    schemas: [...schemas.keys()].toSorted(),
    budget: { day: today, limit: budget.limit, used: budget.used, step: budget.step },
    control: { ...row.control, only: controlOf(row.control, budget.step, now).only },
    retention: row.retention,
    limits: row.limits,
    rawDays,
    apps: row.apps,
    ...(scope.actor.role === "admin" ? { keys: row.keys } : {})
  };
}

/**
 * The keys after retiring one: `undefined` when the key is not an active key of the project, or
 * when it is the last active one.
 *
 * @param keys - The project's keys.
 * @param key - The key to retire.
 * @param today - Today, UTC.
 * @returns The keys with the key retired today, or `undefined`.
 */
function retired(
  keys: readonly ProjectKey[],
  key: string,
  today: string
): ProjectKey[] | undefined {
  const active = keys.filter(entry => entry.retiredAt === undefined);
  if (active.length < 2 || !active.some(entry => entry.key === key)) return;
  return keys.map(entry =>
    entry.key === key && entry.retiredAt === undefined ? { ...entry, retiredAt: today } : entry
  );
}

/**
 * Builds the `projects` group of the read API.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @returns The group.
 */
export function createReadProjectsApi(ctx: ServerContext, modules: ReadModules): ReadProjectsApi {
  const { projects } = modules;
  /**
   * Runs one write of the shared database for a project and drops this isolate's cached row and
   * remembered miss.
   *
   * @param env - The request's bindings.
   * @param row - The project row; its id is bound as `?1`.
   * @param sql - The statement.
   * @param values - The values bound from `?2` on.
   */
  const write = async (env: WorkerEnv, row: ProjectRow, sql: string, ...values: unknown[]) => {
    await projects.shared().run(env, sql, row.project, ...values);
    projects.drop(row.project);
  };
  return {
    list: guardedCall(ctx, modules, "projects.list", isNothing, async env =>
      ok(await listProjects(projects, env, Date.now(), ctx.config))
    ),
    get: guarded(ctx, modules, "projects.get", isProjectInput, async (_input, scope) =>
      ok(await viewOf(scope, Date.now()))
    ),
    setControl: guarded(
      ctx,
      modules,
      "projects.setControl",
      isControlInput,
      async (input, scope) => {
        const patch = JSON.stringify(input.control);
        await write(
          scope.env,
          scope.found.row,
          "UPDATE projects SET control = json_patch(control, ?2) WHERE project = ?1 AND json_patch(control, ?2) <> control",
          patch
        );
        return ok({ done: true });
      }
    ),
    setBudget: guarded(ctx, modules, "projects.setBudget", isBudgetInput, async (input, scope) => {
      await write(
        scope.env,
        scope.found.row,
        "UPDATE projects SET budget = ?2 WHERE project = ?1 AND budget <> ?2",
        input.budget
      );
      return ok({ done: true });
    }),
    setRetention: guarded(
      ctx,
      modules,
      "projects.setRetention",
      isRetentionInput,
      async (input, scope) => {
        if (input.retention.archive === true) return refused(400, "archive-not-available");
        await write(
          scope.env,
          scope.found.row,
          "UPDATE projects SET retention = json_patch(retention, ?2) WHERE project = ?1 AND json_patch(retention, ?2) <> retention",
          JSON.stringify(input.retention)
        );
        return ok({ done: true });
      }
    ),
    rotateKey: guarded(
      ctx,
      modules,
      "projects.rotateKey",
      isProjectInput,
      async (_input, scope) => {
        const key = base64url(crypto.getRandomValues(new Uint8Array(keyBytes)));
        const entry: ProjectKey = { key, createdAt: dayOf(Date.now()) };
        await write(
          scope.env,
          scope.found.row,
          "UPDATE projects SET keys = json_insert(keys, '$[#]', json(?2)) WHERE project = ?1",
          JSON.stringify(entry)
        );
        return ok({ key });
      }
    ),
    retireKey: guarded(ctx, modules, "projects.retireKey", isKeyInput, async (input, scope) => {
      // Read the keys as stored now, not as this isolate cached them.
      const stored = await projects
        .shared()
        .first<{ keys: string }>(
          scope.env,
          "SELECT keys FROM projects WHERE project = ?",
          input.project
        );
      const keys: ProjectKey[] = JSON.parse(stored?.keys ?? "[]");

      // Refuse a key that is not active, or the last active one.
      const next = retired(keys, input.key, dayOf(Date.now()));
      if (!next) return refused(400, "bad-input");

      // Store the keys with this one retired today.
      await write(
        scope.env,
        scope.found.row,
        "UPDATE projects SET keys = ?2 WHERE project = ?1",
        JSON.stringify(next)
      );
      return ok({ done: true });
    }),
    registerSchema: guarded(
      ctx,
      modules,
      "projects.registerSchema",
      isSchemaRegistration,
      async (input, scope) => {
        const schema = schemaFrom(input.data);
        const problems = schemaProblems(schema);
        if (problems.length > 0) return { ok: false, status: 400, error: "schema", problems };
        await write(
          scope.env,
          scope.found.row,
          "INSERT INTO schemas (project, schema, data, registered_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (project, schema) DO UPDATE SET data = excluded.data, registered_at = excluded.registered_at WHERE schemas.data <> excluded.data",
          schema.version,
          JSON.stringify(schemaData(schema)),
          Date.now()
        );
        return ok({ schema: schema.version });
      }
    ),
    run: guarded(ctx, modules, "projects.run", isRunInput, runQuery(ctx, modules.runs), answer => ({
      done: answer.done
    }))
  };
}

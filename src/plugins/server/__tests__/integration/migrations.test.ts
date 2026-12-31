import { describe, expect, it } from "vitest";
import { bench, migrate, rows } from "./harness";

const gameTables = [
  "counters",
  "cursors",
  "days",
  "forget",
  "frames",
  "funnel_players",
  "funnel_steps",
  "funnel_steps_work",
  "funnel_work",
  "issue_days",
  "issue_players",
  "issue_raw",
  "issues",
  "metric_players",
  "metrics",
  "metrics_detail",
  "packets",
  "player_calendar",
  "player_days",
  "players",
  "quarantine",
  "receipts",
  "runs",
  "source_maps"
];

const sharedTables = ["audit", "budget_days", "projects", "schemas"];

// Columns later contract versions added to an existing table; a table can exist and still miss one.
const addedColumns: Record<string, string[]> = {
  packets: ["player", "install_week", "steps", "country"],
  days: ["raw", "estimated", "players", "players_scale", "dist", "funnel"],
  issues: ["players"],
  issue_raw: ["players"],
  projects: ["limits", "retention"]
};

async function tablesOf(database: D1Database): Promise<string[]> {
  const found = await rows<{ name: string }>(
    database,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
  );
  return found.map(({ name }) => name);
}

describe("migrations", () => {
  it("every table of contract 04, 08, 09 and issue_raw, funnel_players, funnel_work exists", async () => {
    const { game, shared } = await bench();
    expect(await tablesOf(game)).toEqual(gameTables);
    expect(await tablesOf(shared)).toEqual(sharedTables);
    for (const [table, columns] of Object.entries(addedColumns)) {
      const database = table === "projects" ? shared : game;
      const found = await rows<{ name: string }>(
        database,
        `SELECT name FROM pragma_table_info('${table}')`
      );
      expect(found.map(({ name }) => name)).toEqual(expect.arrayContaining(columns));
    }
    const removed = await rows<{ name: string }>(
      game,
      "SELECT name FROM pragma_table_info('packets') WHERE name IN ('days_since_install', 'days_since_last', 'first_today')"
    );
    expect(removed).toEqual([]);
  });

  // Catches the column missing from a fresh database (every lookup would fail on the read of a
  // row) or without its default (a row written by an older writer would be refused).
  it("a fresh shared database has projects.apps with the default '[]'", async () => {
    const { shared } = await bench();
    const [column] = await rows<{ notnull: number; dflt_value: string }>(
      shared,
      "SELECT \"notnull\", dflt_value FROM pragma_table_info('projects') WHERE name = 'apps'"
    );
    expect(column).toEqual({ notnull: 1, dflt_value: "'[]'" });
  });

  // Catches a migration that cannot run twice (an `ALTER TABLE … ADD COLUMN`): a local create
  // applies every migration file on each run.
  it("applying the shared migration twice in a row succeeds", async () => {
    const { shared } = await bench();
    await migrate(shared, "shared/0001_init.sql");
    await migrate(shared, "shared/0001_init.sql");
    expect(await tablesOf(shared)).toEqual(sharedTables);
  });

  // Catches a game migration that cannot run again (an `ALTER TABLE … ADD COLUMN`, a `CREATE TABLE`
  // without `IF NOT EXISTS`): a local create applies every migration file on each run. A live
  // database gets each file once: the worker framework applies the pending migrations after the
  // deploy and records them.
  it("applying the game migration twice in a row succeeds", async () => {
    const { game } = await bench();
    await migrate(game, "game/0001_init.sql");
    await migrate(game, "game/0001_init.sql");
    expect(await tablesOf(game)).toEqual(gameTables);
  });

  // Catches a copy that loses or doubles the funnel weeks already counted, one that calls their
  // players debug (`real` 0 would show a hidden group), a second run that puts an old value back over
  // a recounted one, and a crash cleanup slipped into the file: every local create runs it again.
  it("0002 after 0001 with rows, twice: the funnel rows are copied once with real = behind, crash marks and cells are untouched", async () => {
    const { game } = await bench();
    // A database of 0001 alone, with what an older worker wrote.
    await game.batch([
      game.prepare("DROP TABLE funnel_steps"),
      game.prepare("DROP TABLE funnel_steps_work"),
      game.prepare(
        "INSERT INTO funnel_players (week, track, step, players, behind, estimated) VALUES ('2026-W48', 'main', 'intro:start', 4, 2, 1), ('2026-W49', 'main', 'intro:start', 9, 9, 0)"
      ),
      game.prepare(
        "INSERT INTO player_days (day, player, version, platform, country, sample, crashed) VALUES ('2026-12-04', 'p', '1.0.3', 'android', 'UA', 1, 1)"
      ),
      game.prepare(
        "INSERT INTO player_calendar (day, player, version, crashed) VALUES ('2026-12-04', 'p', '1.0.3', 1)"
      ),
      game.prepare(
        "INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions) VALUES ('2026-12-04', 'players.crashed', '1.0.3', 'android', '', '', 1, 0, 1)"
      )
    ]);
    const steps = () =>
      rows(game, "SELECT week, players, behind, real, estimated FROM funnel_steps ORDER BY week");

    await migrate(game, "game/0002_honest_ends.sql");
    const old = { week: "2026-W48", players: 4, behind: 2, real: 2, estimated: 1 };
    const open = { week: "2026-W49", players: 9, behind: 9, real: 9, estimated: 0 };
    expect(await steps()).toEqual([old, open]);

    // A night recounted the open week before the file runs again.
    await game
      .prepare("UPDATE funnel_steps SET players = 11, real = 3 WHERE week = '2026-W49'")
      .run();
    await migrate(game, "game/0002_honest_ends.sql");
    expect(await steps()).toEqual([old, { ...open, players: 11, real: 3 }]);

    for (const name of ["player_days", "player_calendar"]) {
      expect(await rows(game, `SELECT crashed FROM ${name}`)).toEqual([{ crashed: 1 }]);
    }
    expect(await rows(game, "SELECT metric, count FROM metrics")).toEqual([
      { metric: "players.crashed", count: 1 }
    ]);
  });
});

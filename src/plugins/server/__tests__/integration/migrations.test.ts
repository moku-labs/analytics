import { describe, expect, it } from "vitest";
import { bench, migrate, rows } from "./harness";

const gameTables = [
  "counters",
  "cursors",
  "days",
  "forget",
  "frames",
  "funnel_players",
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

  // Catches a game migration that cannot run again on a live database (an `ALTER TABLE … ADD
  // COLUMN`, a `CREATE TABLE` without `IF NOT EXISTS`): the deploy step applies the whole file to
  // every live game database before the worker.
  it("applying the game migration twice in a row succeeds", async () => {
    const { game } = await bench();
    await migrate(game, "game/0001_init.sql");
    await migrate(game, "game/0001_init.sql");
    expect(await tablesOf(game)).toEqual(gameTables);
  });
});

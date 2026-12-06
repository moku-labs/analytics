import { describe, expect, it } from "vitest";
import { bench, rows } from "./harness";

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
});

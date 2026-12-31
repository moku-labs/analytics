import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrationsFolders } from "../../migrations";
import { createProject, migrationFiles } from "../../project";
import type { CliIo } from "../../types";

describe("migrationsFolders", () => {
  // Catches a resolver that is off by one folder (right from dist, wrong from source, or the
  // reverse), or that hands back a relative path the host's working directory would change.
  it("returns absolute folders that exist and hold 0001_init.sql", () => {
    const { shared, game } = migrationsFolders();
    for (const folder of [shared, game]) {
      expect(path.isAbsolute(folder)).toBe(true);
      expect(existsSync(path.join(folder, "0001_init.sql"))).toBe(true);
    }
    expect(shared).not.toBe(game);
    expect(path.basename(shared)).toBe("shared");
    expect(path.basename(game)).toBe("game");
  });

  // Catches the two descriptions of the package's migrations drifting apart: the relative default
  // `project create --local` runs against (in project.ts), joined to the package root, must name
  // the same files as the folders the export hands to a host.
  it("names the same files as the relative default of project create --local", async () => {
    const sql: string[] = [];
    const io: CliIo = {
      run: async (_command, args) => {
        sql.push(...args.filter(arg => arg.endsWith(".sql")));
        return { code: 0, stdout: args.join(" ").startsWith("d1 list") ? "[]" : "" };
      },
      read: async () => {
        throw new Error("ENOENT");
      },
      write: async () => {},
      print: () => {}
    };
    await createProject(
      {
        name: "memory-missing",
        stage: "production",
        budget: 30_000,
        plan: "free",
        auditDays: 90,
        registry: "analytics.projects.json",
        shared: "console",
        apps: ["studio.kitto.memorymissing"],
        local: true
      },
      io
    );
    const { shared, game } = migrationsFolders();
    const root = path.dirname(path.dirname(shared));
    const prefix = "node_modules/@moku-labs/analytics/";
    expect(sql.length).toBe(migrationFiles.game.length + migrationFiles.shared.length);
    for (const file of sql) {
      expect(file.startsWith(prefix)).toBe(true);
      expect(existsSync(path.join(root, file.slice(prefix.length)))).toBe(true);
    }
    expect(sql.map(file => path.join(root, file.slice(prefix.length)))).toEqual([
      path.join(game, "0001_init.sql"),
      path.join(game, "0002_honest_ends.sql"),
      path.join(shared, "0001_init.sql")
    ]);
  });
});

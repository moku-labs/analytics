import { describe, expect, it } from "vitest";
import { deleteProject } from "../../project";
import type { CliIo, Registry } from "../../types";

/** What a fake `wrangler d1 list --json` answers. */
type ListAnswer = { code: number; stdout: string };

const path = "analytics.projects.json";
const input = {
  name: "memory-missing",
  stage: "staging",
  confirm: "memory-missing",
  registry: path,
  shared: "console"
};

/**
 * A fake account: the databases it holds, a registry file whose write can fail, and every Wrangler
 * call. `d1 delete` of a database that is not there exits 1, as Wrangler does.
 *
 * @param options - What the account holds and how the seam misbehaves.
 * @param options.databases - The database names the account holds.
 * @param options.failWrites - How many writes throw before one succeeds.
 * @param options.list - Overrides what `d1 list --json` answers.
 * @returns The seam and what it saw.
 */
function account(options: { databases: string[]; failWrites?: number; list?: ListAnswer }) {
  const registry: Registry = {
    projects: [
      {
        project: "mm7k2",
        name: "memory-missing",
        database: "memoryMissing",
        d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" },
        stages: ["production", "staging"]
      }
    ],
    timeKeys: {}
  };
  const files = new Map([[path, JSON.stringify(registry)]]);
  const calls: string[][] = [];
  const databases = new Set(options.databases);
  let failWrites = options.failWrites ?? 0;
  const io: CliIo = {
    run: async (_command, args) => {
      calls.push([...args]);
      if (args[1] === "list") {
        return (
          options.list ?? {
            code: 0,
            stdout: JSON.stringify([...databases].map(name => ({ name })))
          }
        );
      }
      if (args[1] === "delete")
        return { code: databases.delete(args[2] ?? "") ? 0 : 1, stdout: "" };
      return { code: 0, stdout: "" };
    },
    read: async file => files.get(file) ?? "",
    write: async (file, text) => {
      if (failWrites > 0) {
        failWrites -= 1;
        throw new Error("EIO: the registry file is locked");
      }
      files.set(file, text);
    },
    print: () => {}
  };
  const stages = (): string[] => JSON.parse(files.get(path) ?? "{}").projects[0]?.stages ?? [];
  return { io, calls, stages };
}

describe("deleteProject: everything keyed by the project", () => {
  // Catches `budget_days` rows left behind (the "all games" card would keep counting a deleted
  // game), the step placed after the database delete (a failure there would leave rows and no
  // database), a DELETE that reaches the audit record, and a statement for another project.
  it("deletes the budget days rows before the game database, and never the audit rows", async () => {
    const { io, calls } = account({ databases: ["memory-missing-staging"] });
    const result = await deleteProject(input, io);
    expect(result.ok).toBe(true);
    const statements = calls.map(args => args.at(-1) ?? "");
    const order = ["projects", "schemas", "budget_days"].map(table =>
      statements.indexOf(`DELETE FROM ${table} WHERE project = 'mm7k2'`)
    );
    const dropped = calls.findIndex(args => args[1] === "delete");
    expect(order).toEqual([0, 1, 2]);
    expect(dropped).toBe(3);
    expect(calls.flat().some(word => /\baudit\b/i.test(word))).toBe(false);
  });
});

describe("deleteProject: a repeat", () => {
  // Catches a delete that cannot be run twice: `d1 delete` took the database, the registry write
  // failed, and the repeat stops on "database not found" for good, so the project can never be
  // removed from the registry. Also catches a write that throws out of the helper.
  it("after a failed registry write finishes: the missing database is not a failure", async () => {
    const { io, calls, stages } = account({
      databases: ["memory-missing-staging"],
      failWrites: 1
    });
    const first = await deleteProject(input, io);
    expect(first).toEqual({
      ok: false,
      error:
        "write the registry failed (EIO: the registry file is locked); done: delete the projects row, delete the schemas rows, delete the budget days rows, delete the game database"
    });
    expect(stages()).toEqual(["production", "staging"]);

    const second = await deleteProject(input, io);
    expect(second).toEqual({ ok: true, value: { name: "memory-missing", stage: "staging" } });
    expect(stages()).toEqual(["production"]);
    // The second run tried the delete, saw the failure, and asked the list before going on.
    const deletes = calls.filter(args => args[1] === "delete");
    expect(deletes).toHaveLength(2);
    expect(calls.at(-1)).toEqual(["d1", "list", "--json"]);
  });

  // Catches a failed delete taken for "already gone" when the database is still there: the
  // registry would lose a project whose database keeps costing.
  it("a failed `d1 delete` of a database the account still holds stays a failure", async () => {
    const { io, stages } = account({ databases: ["memory-missing-staging"] });
    // Another database name in the list: this one is held, so the delete failing is real.
    const run = io.run;
    io.run = async (command, args, text) =>
      args[1] === "delete" ? { code: 1, stdout: "" } : run(command, args, text);
    const result = await deleteProject(input, io);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("delete the game database failed (exit 1)");
    expect(stages()).toEqual(["production", "staging"]);
  });

  // Catches "not listed" read from a list that failed, is not JSON or is not a list: with no proof
  // the database is gone, the failure must stand.
  it("a list that fails or cannot be read proves nothing: the failure stands", async () => {
    const lists = [
      { code: 1, stdout: "" },
      { code: 0, stdout: "not json" },
      { code: 0, stdout: `{"name":"memory-missing-staging"}` },
      { code: 0, stdout: `["memory-missing-staging"]` }
    ];
    for (const list of lists) {
      const { io, stages } = account({ databases: [], list });
      const result = await deleteProject(input, io);
      expect(result.ok, list.stdout).toBe(false);
      expect(stages(), list.stdout).toEqual(["production", "staging"]);
    }
  });
});

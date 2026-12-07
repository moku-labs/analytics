import { describe, expect, it } from "vitest";
import { defineSchema, schemaData, schemaProblems } from "../../../protocol";
import { deleteProject, listProjects, registerSchema } from "../../project";
import type { CliIo, Registry, RegistryEntry } from "../../types";

type Call = { command: string; args: readonly string[] };

const path = "analytics.projects.json";

/**
 * A fake io over a map of files; `fails` is the first words of a Wrangler command that exits 1.
 *
 * @param files - The files by path.
 * @param fails - The command that fails, as `"d1 delete"`.
 * @returns The io and what it saw.
 */
function fakeIo(files: Record<string, string> = {}, fails = "") {
  const calls: Call[] = [];
  const written = new Map(Object.entries(files));
  const printed: string[] = [];
  const io: CliIo = {
    run: async (command, args) => {
      calls.push({ command, args });
      const failed = fails !== "" && args.join(" ").startsWith(fails);
      return { code: failed ? 1 : 0, stdout: "" };
    },
    read: async file => {
      const text = written.get(file);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    write: async (file, text) => {
      written.set(file, text);
    },
    print: line => {
      printed.push(line);
    }
  };
  return { io, calls, written, printed };
}

/**
 * One registry entry.
 *
 * @param stages - The stages the project was created in.
 * @param name - The slug.
 * @returns The entry.
 */
function entryOf(stages: string[], name = "memory-missing"): RegistryEntry {
  return {
    project: name === "memory-missing" ? "mm7k2" : "sc9x1",
    name,
    database: name === "memory-missing" ? "memoryMissing" : "spaceCat",
    d1: { name, binding: `DB_${name.toUpperCase().replaceAll("-", "_")}` },
    stages
  };
}

/**
 * A registry file's text.
 *
 * @param entries - The entries.
 * @returns The JSON text.
 */
function registryText(...entries: RegistryEntry[]): string {
  const registry: Registry = {
    projects: entries,
    timeKeys: { production: "KEY", staging: "KEY2" }
  };
  return JSON.stringify(registry);
}

/**
 * The registry as the io holds it now.
 *
 * @param written - The files.
 * @returns The parsed registry.
 */
function stored(written: Map<string, string>): Registry {
  return JSON.parse(written.get(path) ?? "{}");
}

describe("listProjects", () => {
  // Catches a list that throws or calls wrangler for a registry that is not there yet, and one
  // that shows only the first stage of an entry or forgets the entry's database key.
  it("answers an empty list for no registry, and a row per stage of each entry", async () => {
    const none = fakeIo();
    expect(await listProjects({ registry: path }, none.io)).toEqual({ ok: true, value: [] });
    expect(none.calls).toEqual([]);

    const filled = fakeIo({
      [path]: registryText(entryOf(["production", "staging"]), entryOf(["production"], "space-cat"))
    });
    const result = await listProjects({ registry: path }, filled.io);
    expect(result).toEqual({
      ok: true,
      value: [
        {
          name: "memory-missing",
          project: "mm7k2",
          stage: "production",
          database: "memoryMissing"
        },
        { name: "memory-missing", project: "mm7k2", stage: "staging", database: "memoryMissing" },
        { name: "space-cat", project: "sc9x1", stage: "production", database: "spaceCat" }
      ]
    });
    expect(filled.calls).toEqual([]);
  });

  // Catches `--local` that lists the deployed stages (a person looking at their dev database sees
  // production rows), and a registry that is not JSON read as empty.
  it("with local lists only the local stage, and refuses a registry that is not JSON", async () => {
    const { io } = fakeIo({ [path]: registryText(entryOf(["production", "local"])) });
    const result = await listProjects({ registry: path, local: true }, io);
    expect(result).toEqual({
      ok: true,
      value: [
        { name: "memory-missing", project: "mm7k2", stage: "local", database: "memoryMissing" }
      ]
    });
    const broken = fakeIo({ [path]: "{no" });
    expect(await listProjects({ registry: path }, broken.io)).toEqual({
      ok: false,
      error: `${path} is not JSON`
    });
  });
});

const remove = { name: "memory-missing", stage: "staging", registry: path, shared: "console" };

describe("deleteProject", () => {
  // Catches a delete that goes ahead on a wrong or empty confirmation: it would drop a game's
  // database for a mistyped name.
  it("refuses unless confirm equals the name, and runs no command", async () => {
    const { io, calls, written } = fakeIo({ [path]: registryText(entryOf(["staging"])) });
    const before = written.get(path);
    for (const confirm of ["", "memory", "Memory-Missing"]) {
      expect(await deleteProject({ ...remove, confirm }, io)).toEqual({
        ok: false,
        error: expect.stringContaining("memory-missing")
      });
    }
    expect(calls).toEqual([]);
    expect(written.get(path)).toBe(before);
  });

  // Catches a delete of a name the registry lacks for that stage (a typo, or the stage of another
  // deployment) reaching wrangler: it would delete a database that is not in the registry's list.
  it("refuses a name the registry does not have for the stage, and runs no command", async () => {
    const { io, calls } = fakeIo({ [path]: registryText(entryOf(["production"])) });
    const confirm = "memory-missing";
    const wrongStage = await deleteProject({ ...remove, confirm }, io);
    expect(wrongStage).toEqual({ ok: false, error: "memory-missing is not in staging" });
    const unknown = await deleteProject({ ...remove, name: "space-cat", confirm: "space-cat" }, io);
    expect(unknown).toEqual({ ok: false, error: "space-cat is not in staging" });
    const none = fakeIo();
    expect(await deleteProject({ ...remove, confirm }, none.io)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    expect(none.calls).toEqual([]);
  });

  // Catches rows left behind in the shared database, the wrong stage's database name, a database
  // deleted before the rows, and a registry rewritten before every command succeeded.
  it("runs its commands in order on the names of the stage, then rewrites the registry", async () => {
    const { io, calls, written, printed } = fakeIo({
      [path]: registryText(entryOf(["production", "staging"]))
    });
    const result = await deleteProject({ ...remove, confirm: "memory-missing" }, io);
    expect(printed).toEqual(["deleted memory-missing from staging"]);
    expect(result).toEqual({ ok: true, value: { name: "memory-missing", stage: "staging" } });
    expect(calls.map(({ command }) => command)).toEqual([
      "wrangler",
      "wrangler",
      "wrangler",
      "wrangler"
    ]);
    expect(calls.map(({ args }) => args)).toEqual([
      [
        "d1",
        "execute",
        "console-staging",
        "--remote",
        "--command",
        "DELETE FROM projects WHERE project = 'mm7k2'"
      ],
      [
        "d1",
        "execute",
        "console-staging",
        "--remote",
        "--command",
        "DELETE FROM schemas WHERE project = 'mm7k2'"
      ],
      [
        "d1",
        "execute",
        "console-staging",
        "--remote",
        "--command",
        "DELETE FROM budget_days WHERE project = 'mm7k2'"
      ],
      ["d1", "delete", "memory-missing-staging", "-y"]
    ]);
    expect(stored(written).projects[0]?.stages).toEqual(["production"]);
  });

  // Catches a failed step that is taken for success: the registry would lose a project whose
  // database is still there, and the person could not tell what already ran.
  it("stops at the first failed step, says what ran and leaves the registry untouched", async () => {
    const text = registryText(entryOf(["staging"]));
    const late = fakeIo({ [path]: text }, "d1 delete");
    expect(await deleteProject({ ...remove, confirm: "memory-missing" }, late.io)).toEqual({
      ok: false,
      error:
        "delete the game database failed (exit 1); done: delete the projects row, delete the schemas rows, delete the budget days rows"
    });
    expect(late.written.get(path)).toBe(text);

    const early = fakeIo({ [path]: text }, "d1 execute");
    const result = await deleteProject({ ...remove, confirm: "memory-missing" }, early.io);
    expect(result).toEqual({
      ok: false,
      error: "delete the projects row failed (exit 1); done: nothing"
    });
    expect(early.calls).toHaveLength(1);
    expect(early.written.get(path)).toBe(text);
  });

  // Catches a registry that loses the whole entry (and every other stage's database) when one
  // stage is deleted, and one that keeps an entry with no stage.
  it("removes only the stage from an entry with two, and the entry when none is left", async () => {
    const two = fakeIo({
      [path]: registryText(entryOf(["production", "staging"]), entryOf(["staging"], "space-cat"))
    });
    await deleteProject({ ...remove, stage: "production", confirm: "memory-missing" }, two.io);
    const afterOne = stored(two.written);
    expect(afterOne.projects.map(entry => [entry.name, entry.stages])).toEqual([
      ["memory-missing", ["staging"]],
      ["space-cat", ["staging"]]
    ]);
    expect(afterOne.timeKeys).toEqual({ production: "KEY", staging: "KEY2" });
    expect(two.calls.at(-1)?.args).toEqual(["d1", "delete", "memory-missing", "-y"]);

    await deleteProject({ ...remove, confirm: "memory-missing" }, two.io);
    expect(stored(two.written).projects.map(entry => entry.name)).toEqual(["space-cat"]);
  });

  // Catches `--local` that reaches Cloudflare: a local clean-up must never delete a remote
  // database or touch a remote row.
  it("with local makes no remote command and removes the local stage", async () => {
    const { io, calls, written } = fakeIo({
      [path]: registryText(entryOf(["production", "local"]))
    });
    const result = await deleteProject({ ...remove, local: true, confirm: "memory-missing" }, io);
    expect(result.ok).toBe(true);
    expect(calls.map(({ args }) => args)).toEqual([
      [
        "d1",
        "execute",
        "console",
        "--local",
        "--command",
        "DELETE FROM projects WHERE project = 'mm7k2'"
      ],
      [
        "d1",
        "execute",
        "console",
        "--local",
        "--command",
        "DELETE FROM schemas WHERE project = 'mm7k2'"
      ],
      [
        "d1",
        "execute",
        "console",
        "--local",
        "--command",
        "DELETE FROM budget_days WHERE project = 'mm7k2'"
      ]
    ]);
    expect(calls.some(({ args }) => args.includes("--remote") || args.includes("delete"))).toBe(
      false
    );
    expect(stored(written).projects[0]?.stages).toEqual(["production"]);
  });
});

const register = { project: "mm7k2", stage: "staging", registry: path, shared: "console" };
const good = defineSchema({ version: "1-0-0", offers: ["starter"] });

describe("a registry file of the wrong shape", () => {
  const entry = entryOf(["staging"]);
  const shapes = [
    `{"projects":"x"}`,
    `{"projects":[null]}`,
    `{"projects":[{"project":"mm7k2","name":"memory-missing","stages":"staging"}]}`,
    `{"projects":[{"project":1,"name":"memory-missing","database":"d","d1":{"name":"n"},"stages":[]}]}`,
    JSON.stringify({ projects: [{ ...entry, d1: undefined }] }),
    JSON.stringify({ projects: [entry], timeKeys: [] }),
    JSON.stringify({ projects: [entry], timeKeys: { staging: 1 } }),
    "[]",
    "null"
  ];

  // Catches a registry like {"projects":"x"} passing the read: listing, deleting and registering
  // would throw a TypeError out of the helper, and a bad entry would reach a `d1 delete`.
  it("is refused by list, delete and register, which run no command and write nothing", async () => {
    for (const shape of shapes) {
      const { io, calls, written } = fakeIo({ [path]: shape });
      const refusal = { ok: false, error: `${path} is not a registry` };
      expect(await listProjects({ registry: path }, io), shape).toEqual(refusal);
      expect(await deleteProject({ ...remove, confirm: "memory-missing" }, io), shape).toEqual(
        refusal
      );
      expect(await registerSchema({ ...register, schema: good }, io), shape).toEqual(refusal);
      expect(calls, shape).toEqual([]);
      expect(written.get(path), shape).toBe(shape);
    }
  });
});

describe("registerSchema", () => {
  // Catches a schema stored under a project the registry has not made for the stage: the row would
  // sit in a shared database that no game of this stage reads.
  it("refuses a project the registry lacks for the stage, and runs no command", async () => {
    const { io, calls } = fakeIo({ [path]: registryText(entryOf(["production"])) });
    const wrongStage = await registerSchema({ ...register, schema: good }, io);
    expect(wrongStage).toEqual({ ok: false, error: "mm7k2 is not in staging" });
    const unknown = await registerSchema({ ...register, project: "nope", schema: good }, io);
    expect(unknown).toEqual({ ok: false, error: "nope is not in staging" });
    expect(calls).toEqual([]);
  });

  // Catches a schema with problems stored: the server would count packets against a schema that
  // left entries out, and the person would not be told which.
  it("refuses a schema with problems, lists them and runs no command", async () => {
    const { io, calls } = fakeIo({ [path]: registryText(entryOf(["staging"])) });
    const bad = defineSchema({ version: "one" });
    const result = await registerSchema({ ...register, schema: bad }, io);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const problems = schemaProblems(bad);
    expect(problems.length).toBeGreaterThan(0);
    expect(result.error).toBe(
      `the schema has ${problems.length} problem(s): ${problems.join("; ")}`
    );
    expect(calls).toEqual([]);
  });

  // Catches an insert that loses the data, stores another version's key, or loses the upsert (a
  // second registration of a version would fail instead of replacing the changed data).
  it("a good schema issues one insert of its data on the stage's shared database", async () => {
    const { io, calls, printed } = fakeIo({ [path]: registryText(entryOf(["staging"])) });
    const result = await registerSchema({ ...register, schema: good }, io);
    expect(result).toEqual({ ok: true, value: { version: "1-0-0" } });
    expect(calls).toHaveLength(1);
    const args = calls[0]?.args ?? [];
    expect(args.slice(0, 5)).toEqual(["d1", "execute", "console-staging", "--remote", "--command"]);
    const sql = args[5] ?? "";
    expect(sql).toMatch(
      /^INSERT INTO schemas \(project, schema, data, registered_at\) VALUES \('mm7k2', '1-0-0', '(.*)', \d+\) ON CONFLICT \(project, schema\) DO UPDATE SET data = excluded\.data, registered_at = excluded\.registered_at WHERE schemas\.data <> excluded\.data$/
    );
    const data = /'(\{.*\})'/.exec(sql)?.[1] ?? "";
    expect(JSON.parse(data)).toEqual(structuredClone(schemaData(good)));
    expect(printed.join("\n")).toContain("1-0-0");
  });

  // Catches a quote in the project id (it comes from a hand-edited file) ending the SQL text early:
  // a statement that fails, or worse one that runs the rest as SQL. And `--local` reaching the
  // remote database.
  it("doubles quotes in the project id, and with local uses the local database only", async () => {
    const odd = { ...entryOf(["local"]), project: "a'b" };
    const { io, calls } = fakeIo({ [path]: registryText(odd) });
    const result = await registerSchema(
      { ...register, project: "a'b", schema: good, local: true },
      io
    );
    expect(result.ok).toBe(true);
    const args = calls[0]?.args ?? [];
    expect(args.slice(0, 5)).toEqual(["d1", "execute", "console", "--local", "--command"]);
    expect(args.includes("--remote")).toBe(false);
    expect(args[5]).toContain("VALUES ('a''b', '1-0-0'");
  });
});

import { describe, expect, it } from "vitest";
import { createProject } from "../../project";
import type { CliIo, CreateProjectInput } from "../../types";

type Call = { command: string; args: readonly string[]; input: string | undefined };

/** A fake io: a file system in a map, the commands it was asked to run, the lines it printed. */
function fakeIo(files: Record<string, string> = {}, databases = 2) {
  const calls: Call[] = [];
  const printed: string[] = [];
  const written = new Map<string, string>(Object.entries(files));
  const io: CliIo = {
    run: async (command, args, input) => {
      calls.push({ command, args, input });
      if (args.join(" ").startsWith("d1 list")) {
        const list = Array.from({ length: databases }, (_, index) => ({ name: `db-${index}` }));
        return { code: 0, stdout: JSON.stringify(list) };
      }
      return { code: 0, stdout: "" };
    },
    read: async path => {
      const text = written.get(path);
      if (text === undefined) throw new Error(`ENOENT: ${path}`);
      return text;
    },
    write: async (path, text) => {
      written.set(path, text);
    },
    print: line => {
      printed.push(line);
    }
  };
  return { io, calls, printed, written };
}

const input: CreateProjectInput = {
  name: "memory-missing",
  stage: "production",
  budget: 30_000,
  plan: "free",
  auditDays: 90,
  registry: "analytics.projects.json",
  shared: "console",
  apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"]
};

/** The SQL that inserts the projects row. */
function insertOf(calls: Call[]): string {
  const call = calls.find(({ args }) => args.some(arg => arg.startsWith("INSERT INTO projects")));
  return call?.args.find(arg => arg.startsWith("INSERT INTO projects")) ?? "";
}

describe("project:create", () => {
  it("prints the four values, the build key once", async () => {
    const { io, calls, printed, written } = fakeIo();
    const result = await createProject(input, io);
    if (!result.ok) throw new Error(result.error);
    const { project, key, timeKey } = result.value;
    const text = printed.join("\n");
    expect(text).toContain(project);
    expect(text).toContain(key);
    expect(text).toContain(timeKey);
    const buildLines = printed.filter(line => line.startsWith("build key"));
    expect(buildLines).toHaveLength(1);
    const buildKey = buildLines[0]?.split(/\s+/)[2] ?? "";
    expect(buildKey).toMatch(/^[\w-]{43}$/);
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(text.split(buildKey)).toHaveLength(2);
    expect(JSON.stringify(result.value)).not.toContain(buildKey);
    expect(JSON.stringify([...written.values()])).not.toContain(buildKey);
    expect(JSON.stringify(calls)).not.toContain(buildKey);
  });

  it("writes limits.funnelRead", async () => {
    const { io, calls } = fakeIo();
    await createProject(input, io);
    const sql = insertOf(calls);
    const limits = /'(\{"quarantineRows"[^']*)'/.exec(sql)?.[1] ?? "{}";
    expect(JSON.parse(limits)).toEqual({
      quarantineRows: 300,
      metricsRows: 30_000,
      receipts: 300,
      uniqueRows: 1_000_000,
      funnelRead: 1_000_000,
      playersRead: 1_000_000,
      forgetRead: 1_000_000
    });
  });

  it("writes limits.playersRead", async () => {
    const { io, calls } = fakeIo();
    await createProject(input, io);
    const limits = /'(\{"quarantineRows"[^']*)'/.exec(insertOf(calls))?.[1] ?? "{}";
    const parsed: { playersRead?: number } = JSON.parse(limits);
    expect(parsed.playersRead).toBe(1_000_000);
  });

  // Catches a project made without the read ceiling of the forget steps (N45): the server would
  // compare against nothing and never stop on reads.
  it("project:create writes limits.forgetRead", async () => {
    const { io, calls } = fakeIo();
    await createProject(input, io);
    const limits = /'(\{"quarantineRows"[^']*)'/.exec(insertOf(calls))?.[1] ?? "{}";
    const parsed: { forgetRead?: number } = JSON.parse(limits);
    expect(parsed.forgetRead).toBe(1_000_000);
  });

  it("refuses a name the registry has for the stage and the eleventh database", async () => {
    const first = fakeIo();
    await createProject(input, first.io);
    const registry = Object.fromEntries(first.written);
    const again = fakeIo(registry);
    const duplicate = await createProject(input, again.io);
    expect(duplicate).toMatchObject({ ok: false });
    expect(again.calls.some(({ args }) => args[0] === "d1" && args[1] === "create")).toBe(false);
    const staging = await createProject({ ...input, stage: "staging" }, fakeIo(registry).io);
    expect(staging.ok).toBe(true);
    const full = fakeIo({}, 10);
    const eleventh = await createProject(input, full.io);
    expect(eleventh).toEqual({ ok: false, error: expect.stringContaining("10") });
    expect(full.calls.some(({ args }) => args[1] === "create")).toBe(false);
  });

  // Catches a refusal that reads "the account holds undefined databases" when wrangler prints a
  // JSON object (an error body) instead of the list: nothing may be created on a guess.
  it("refuses with a clear reason when wrangler d1 list prints JSON that is not a list", async () => {
    const { io, calls } = fakeIo();
    const run: CliIo["run"] = async (command, args, stdin) => {
      calls.push({ command, args, input: stdin });
      return { code: 0, stdout: JSON.stringify({ error: "not logged in" }) };
    };
    const result = await createProject(input, { ...io, run });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("did not print a list") });
    expect(JSON.stringify(result)).not.toContain("undefined");
    expect(calls.some(({ args }) => args[1] === "create")).toBe(false);
  });

  it("with local: true every call carries --local and none creates a remote database", async () => {
    const { io, calls, printed } = fakeIo({}, 10);
    const result = await createProject({ ...input, local: true }, io);
    expect(result.ok).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    for (const { args } of calls) expect(args).toContain("--local");
    expect(calls.some(({ args }) => args.includes("create") || args.includes("secret"))).toBe(
      false
    );
    const files = calls.flatMap(({ args }) => args.filter(arg => arg.endsWith(".sql")));
    expect(files).toEqual([
      "node_modules/@moku-labs/analytics/migrations/game/0001_init.sql",
      "node_modules/@moku-labs/analytics/migrations/game/0002_honest_ends.sql",
      "node_modules/@moku-labs/analytics/migrations/shared/0001_init.sql"
    ]);
    expect(printed.some(line => line.startsWith("ANALYTICS_TIME_KEY="))).toBe(true);
  });

  // Catches an insert that drops the apps, writes them as another text than JSON, or reorders
  // them: the release id must stay first, and the column must be named, not guessed by position.
  it("the insert carries the apps as JSON in the order given, in the apps column", async () => {
    const { io, calls } = fakeIo();
    const apps = ["studio.kitto.memorymissing.debug", "studio.kitto.memorymissing"];
    await createProject({ ...input, apps }, io);
    const sql = insertOf(calls);
    expect(sql).toContain("created_at, apps) VALUES (");
    expect(sql.endsWith(`, '${JSON.stringify(apps)}')`)).toBe(true);
  });

  // Catches a list that is let through: an empty list, a fifth id, a repeat or an id with a space
  // would be stored and later widen what a receipt check accepts. Each must run nothing and not
  // even read the registry (here a registry that is not JSON, whose own error must not appear).
  it("refuses an empty list, five ids, a repeat and an id with a space, and runs nothing", async () => {
    const five = ["a", "b", "c", "d", "e"];
    const refused: [string[], string][] = [
      [[], "not 0"],
      [five, "not 5"],
      [["a", "b", "a"], `"a" is listed twice`],
      [["studio kitto"], `"studio kitto" is not an app id`],
      [["ok", ""], `"" is not an app id`],
      [["a".repeat(156)], "is not an app id"]
    ];
    for (const [apps, reason] of refused) {
      const { io, calls, written } = fakeIo({ [input.registry]: "{not json" });
      const result = await createProject({ ...input, apps }, io);
      expect(result, JSON.stringify(apps)).toEqual({
        ok: false,
        error: expect.stringContaining(reason)
      });
      expect(calls).toEqual([]);
      expect(written.get(input.registry)).toBe("{not json");
    }
  });

  // Catches the boundaries moved: four ids and an id of 155 characters are the most allowed.
  it("accepts four ids and an id of 155 characters", async () => {
    const apps = ["a", "b", "c", "x".repeat(155)];
    const { io, calls } = fakeIo();
    const result = await createProject({ ...input, apps }, io);
    expect(result.ok).toBe(true);
    expect(insertOf(calls)).toContain(JSON.stringify(apps));
  });

  // Catches a local create that is not repeatable: it re-applies both migration files each time,
  // so a second create (another game, the same local database) must apply them again and succeed.
  it("two local creates in a row both succeed and both apply the migrations", async () => {
    const first = fakeIo();
    const made = await createProject({ ...input, local: true }, first.io);
    expect(made.ok).toBe(true);
    const second = fakeIo(Object.fromEntries(first.written));
    const other = await createProject({ ...input, name: "space-cat", local: true }, second.io);
    expect(other.ok).toBe(true);
    for (const { calls } of [first, second]) {
      const files = calls.flatMap(({ args }) => args.filter(arg => arg.endsWith(".sql")));
      expect(files).toHaveLength(3);
      expect(insertOf(calls)).toContain(JSON.stringify(input.apps));
    }
  });

  it("makes the time key pair once per stage and prints the same public key later", async () => {
    const first = fakeIo();
    const made = await createProject(input, first.io);
    const secrets = first.calls.filter(({ args }) => args[0] === "secret");
    expect(secrets).toHaveLength(1);
    expect(secrets[0]?.input).toMatch(/^[\w+/=]{100,}$/);
    const second = fakeIo(Object.fromEntries(first.written));
    const other = await createProject({ ...input, name: "space-cat" }, second.io);
    expect(second.calls.some(({ args }) => args[0] === "secret")).toBe(false);
    if (!(made.ok && other.ok)) throw new Error("not created");
    expect(other.value.timeKey).toBe(made.value.timeKey);
  });
});

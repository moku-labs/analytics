import { describe, expect, it } from "vitest";
import { setProjectApps } from "../../project";
import type { CliIo, Registry } from "../../types";

const path = "analytics.projects.json";
const input = {
  name: "memory-missing",
  stage: "staging",
  registry: path,
  shared: "console",
  apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"]
};

const registry: Registry = {
  projects: [
    {
      project: "mm7k2",
      name: "memory-missing",
      database: "memoryMissing",
      d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" },
      stages: ["staging", "local"]
    },
    {
      project: "oth3r",
      name: "other-game",
      database: "otherGame",
      d1: { name: "other-game", binding: "DB_OTHER_GAME" },
      stages: ["production"]
    }
  ],
  timeKeys: {}
};

/**
 * A fake seam over one registry file: every Wrangler call, every write and every print.
 *
 * @param options - How the seam misbehaves.
 * @param options.code - The exit code of Wrangler.
 * @param options.throws - Whether Wrangler cannot start.
 * @returns The seam and what it saw.
 */
function setup(options: { code?: number; throws?: boolean } = {}) {
  const calls: string[][] = [];
  const writes: string[] = [];
  const printed: string[] = [];
  const io: CliIo = {
    run: async (_command, args) => {
      calls.push([...args]);
      if (options.throws) throw new Error("spawn bunx ENOENT");
      return { code: options.code ?? 0, stdout: "" };
    },
    read: async () => JSON.stringify(registry),
    write: async (file, text) => {
      writes.push(`${file}:${text}`);
    },
    print: line => printed.push(line)
  };
  return { io, calls, writes, printed };
}

describe("setProjectApps: the statement", () => {
  // Catches a statement that changes another project (the WHERE taken from the name of another
  // entry or dropped), the apps written in another form than the JSON `appsOf` reads, a database
  // of another stage, and a second statement (the registry or the keys touched as well).
  it("runs one UPDATE of the project's row on the stage's shared database, and writes no file", async () => {
    const { io, calls, writes, printed } = setup();
    const result = await setProjectApps(input, io);
    expect(result).toEqual({ ok: true, value: { project: "mm7k2", apps: input.apps } });
    expect(calls).toEqual([
      [
        "d1",
        "execute",
        "console-staging",
        "--remote",
        "--command",
        `UPDATE projects SET apps = '["studio.kitto.memorymissing","studio.kitto.memorymissing.debug"]' WHERE project = 'mm7k2'`
      ]
    ]);
    expect(writes).toEqual([]);
    expect(printed).toEqual([
      "apps of memory-missing in staging: studio.kitto.memorymissing, studio.kitto.memorymissing.debug"
    ]);
  });

  // Catches the order of the list changed or sorted: the release id goes first, and a receipt
  // check asks the ids in the order stored.
  it("keeps the order given, the release id first", async () => {
    const { io, calls } = setup();
    await setProjectApps({ ...input, apps: ["z.release", "a.debug"] }, io);
    expect(calls[0]?.at(-1)).toContain(`'["z.release","a.debug"]'`);
  });

  // Catches `--local` ignored (a Cloudflare database changed by a local run), the stage's suffix
  // added to the local database, and the registry lookup using the stage instead of `local`.
  it("with local it runs on the local D1 of the shared database, found by the local stage", async () => {
    const { io, calls } = setup();
    const result = await setProjectApps({ ...input, stage: "staging", local: true }, io);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 4)).toEqual(["d1", "execute", "console", "--local"]);
    expect(calls[0]).not.toContain("--remote");
  });
});

describe("setProjectApps: refusals run nothing", () => {
  const cases: [string, Partial<typeof input>, string][] = [
    ["a bad stage", { stage: "Prod" }, `"Prod" is not a stage name`],
    ["no apps", { apps: [] }, "apps must hold 1 to 4 app ids, not 0"],
    ["five apps", { apps: ["a", "b", "c", "d", "e"] }, "apps must hold 1 to 4 app ids, not 5"],
    ["a repeated id", { apps: ["a.b", "c", "a.b"] }, `"a.b" is listed twice in apps`],
    ["a bad character", { apps: ["a b"] }, `"a b" is not an app id`],
    ["a name the stage lacks", { stage: "production" }, "memory-missing is not in production"],
    ["a name the registry lacks", { name: "no-such" }, "no-such is not in staging"]
  ];

  // Catches a refusal that is checked after the statement ran (a bad list stored for a live
  // game, whose receipts would then all fail), a stage of another project taken for this one's,
  // and the apps rule copied with a gap: each case must name its reason and run nothing.
  it.each(cases)("%s", async (_what, change, reason) => {
    const { io, calls, writes } = setup();
    const result = await setProjectApps({ ...input, ...change }, io);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(reason);
    expect(calls).toEqual([]);
    expect(writes).toEqual([]);
  });

  // Catches the stage refused only without `local`: a local run still goes into database names.
  it("a bad stage is refused also with local", async () => {
    const { io, calls } = setup();
    const result = await setProjectApps({ ...input, stage: "a b", local: true }, io);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  // Catches a registry that is not JSON read as an empty one: the person must see the file is bad.
  it("a registry file that is not JSON is refused, and nothing runs", async () => {
    const { io, calls } = setup();
    io.read = async () => "not json";
    const result = await setProjectApps(input, io);
    expect(result).toEqual({ ok: false, error: `${path} is not JSON` });
    expect(calls).toEqual([]);
  });

  // Catches a JSON file of the wrong shape taken for a registry (or an empty one): nothing runs.
  it("a registry file of the wrong shape is refused, and nothing runs", async () => {
    const { io, calls } = setup();
    io.read = async () => '{"projects": 1}';
    const result = await setProjectApps(input, io);
    expect(result).toEqual({ ok: false, error: `${path} is not a registry` });
    expect(calls).toEqual([]);
  });
});

describe("setProjectApps: a failing Wrangler", () => {
  // Catches a failed statement reported as done (the admin would think the apps are set).
  it("an exit code other than 0 comes back as a failure that names the step", async () => {
    const { io, printed } = setup({ code: 1 });
    const result = await setProjectApps(input, io);
    expect(result).toEqual({ ok: false, error: "set the apps failed (exit 1); done: nothing" });
    expect(printed).toEqual([]);
  });

  // Catches a seam that cannot start Wrangler escaping as a throw out of the helper.
  it("a seam that throws comes back as a failure, never a throw", async () => {
    const { io } = setup({ throws: true });
    const result = await setProjectApps(input, io);
    expect(result).toEqual({
      ok: false,
      error: "set the apps failed (spawn bunx ENOENT); done: nothing"
    });
  });
});

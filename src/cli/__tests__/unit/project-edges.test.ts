import { describe, expect, it } from "vitest";
import { createProject } from "../../project";
import type { CliIo, CreateProjectInput } from "../../types";

type Call = { args: readonly string[]; input: string | undefined };

/**
 * A fake io over a map of files; `fails` is the first words of a Wrangler command that exits 1.
 *
 * @param files - The files by path.
 * @param fails - The command that fails, as `"d1 create"`.
 * @returns The io and what it saw.
 */
function fakeIo(files: Record<string, string> = {}, fails = "") {
  const calls: Call[] = [];
  const written = new Map(Object.entries(files));
  const io: CliIo = {
    run: async (_command, args, input) => {
      calls.push({ args, input });
      const line = args.join(" ");
      if (fails !== "" && line.startsWith(fails)) return { code: 1, stdout: "" };
      return { code: 0, stdout: line.startsWith("d1 list") ? "[]" : "" };
    },
    read: async path => {
      const text = written.get(path);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    write: async (path, text) => {
      written.set(path, text);
    },
    print: () => {}
  };
  return { io, calls, written };
}

const input: CreateProjectInput = {
  name: "memory-missing",
  stage: "production",
  budget: 30_000,
  plan: "free",
  auditDays: 90,
  registry: "analytics.projects.json",
  shared: "console",
  apps: ["studio.kitto.memorymissing"]
};

describe("project:create refusals and failures", () => {
  // Catches a registry that is not JSON being replaced by an empty one (every project in it would
  // be forgotten and its name made again), and an object with no lists read as broken.
  it("refuses a registry that is not JSON, and reads one with no lists as empty", async () => {
    const broken = fakeIo({ [input.registry]: "{not json" });
    expect(await createProject(input, broken.io)).toEqual({
      ok: false,
      error: "analytics.projects.json is not JSON"
    });
    expect(broken.calls).toEqual([]);
    const bare = fakeIo({ [input.registry]: "{}" });
    const made = await createProject(input, bare.io);
    expect(made.ok).toBe(true);
    expect(JSON.parse(bare.written.get(input.registry) ?? "").projects).toHaveLength(1);
  });

  // Catches a failed `wrangler d1 list` taken as an account with room (a project made past the
  // limit), and a stage that already has the name refused for another stage's entry.
  it("refuses when wrangler d1 list fails, and creates nothing", async () => {
    const { io, calls } = fakeIo({}, "d1 list");
    expect(await createProject(input, io)).toEqual({
      ok: false,
      error: "wrangler d1 list failed"
    });
    expect(calls.some(({ args }) => args[1] === "create")).toBe(false);
  });

  // Catches `createProject` rejecting, not returning `{ ok: false }`, when `wrangler d1 list --json`
  // exits 0 with a notice line before the JSON: the parse had no catch.
  it("refuses, and does not throw, when wrangler d1 list prints text that is not JSON", async () => {
    const { io, calls } = fakeIo();
    const noisy: CliIo = {
      ...io,
      run: async (command, args, stdin) =>
        args[1] === "list"
          ? { code: 0, stdout: "update available\n[]" }
          : io.run(command, args, stdin)
    };
    expect(await createProject(input, noisy)).toEqual({
      ok: false,
      error: "wrangler d1 list did not print JSON"
    });
    expect(calls.some(({ args }) => args[1] === "create")).toBe(false);
  });

  // Catches `createProject` rejecting, not returning `{ ok: false }`, when the command itself cannot
  // start (wrangler is not on the path): the `d1 list` call ran outside any try.
  it("refuses, and does not reject, when wrangler cannot be run for the database count", async () => {
    const { io, calls } = fakeIo();
    const missing: CliIo = {
      ...io,
      run: async () => {
        throw new Error("spawn wrangler ENOENT");
      }
    };
    expect(await createProject(input, missing)).toEqual({
      ok: false,
      error: "wrangler d1 list failed (spawn wrangler ENOENT)"
    });
    expect(calls).toEqual([]);
  });

  // Catches a stage named like a member every object has (`constructor`; the others that were
  // tried here have a capital or `_` and are refused by `stageProblem`, see `stage.test.ts`) read
  // as a stage with a time key: no key pair was made, no secret stored, and the run said ok.
  it.each(["constructor"])("makes and stores a time key pair for a stage named %s", async stage => {
    const { io, calls, written } = fakeIo();
    const made = await createProject({ ...input, stage }, io);
    expect(made.ok).toBe(true);
    expect(calls.some(({ args }) => args[0] === "secret" && args[1] === "put")).toBe(true);
    const stored = JSON.parse(written.get(input.registry) ?? "") as {
      timeKeys: Record<string, string>;
    };
    expect(Object.hasOwn(stored.timeKeys, stage)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(stored.timeKeys, stage)?.value).toBe(
      made.ok ? made.value.timeKey : ""
    );
  });

  // Catches a failure that is not named (the person cannot tell what was already made): each step
  // says what it was, its exit code, and what was done before it, or "nothing".
  it("a failed step stops the run and says what failed and what was done", async () => {
    const first = fakeIo({}, "d1 create");
    expect(await createProject(input, first.io)).toEqual({
      ok: false,
      error: "create the database failed (exit 1); done: nothing"
    });
    expect(first.written.has(input.registry)).toBe(false);
    const later = fakeIo({}, "d1 execute");
    expect(await createProject(input, later.io)).toEqual({
      ok: false,
      error:
        "insert the projects row failed (exit 1); done: create the database, write the registry"
    });
    expect(later.written.has(input.registry)).toBe(true);
  });

  // Catches a time key put on the wrong Worker: with a worker name the secret goes to that Worker
  // in that stage, without one to the default.
  it("puts the time key secret on the named worker of the stage", async () => {
    const named = fakeIo();
    await createProject({ ...input, stage: "staging", worker: "console" }, named.io);
    const secret = named.calls.find(({ args }) => args[0] === "secret");
    expect(secret?.args).toEqual([
      "secret",
      "put",
      "ANALYTICS_TIME_KEY",
      "--name",
      "console-staging"
    ]);
    const production = fakeIo();
    await createProject({ ...input, worker: "console" }, production.io);
    expect(production.calls.find(({ args }) => args[0] === "secret")?.args).toEqual([
      "secret",
      "put",
      "ANALYTICS_TIME_KEY",
      "--name",
      "console"
    ]);
    const unnamed = fakeIo();
    await createProject(input, unnamed.io);
    expect(unnamed.calls.find(({ args }) => args[0] === "secret")?.args).toEqual([
      "secret",
      "put",
      "ANALYTICS_TIME_KEY"
    ]);
  });

  // Catches a project of another stage blocking this one, a paid plan that is held to the Free
  // plan's ten databases and a local run that asks the account at all.
  it("a name in another stage is allowed, and a paid plan or a local run skips the database count", async () => {
    const first = fakeIo();
    await createProject(input, first.io);
    const registry = first.written.get(input.registry) ?? "";
    const staging = fakeIo({ [input.registry]: registry });
    const inStaging = await createProject({ ...input, stage: "staging" }, staging.io);
    expect(inStaging.ok).toBe(true);
    const paid = fakeIo();
    const onPaid = await createProject({ ...input, plan: "paid" }, paid.io);
    expect(onPaid.ok).toBe(true);
    expect(paid.calls.some(({ args }) => args[0] === "d1" && args[1] === "list")).toBe(false);
    const local = fakeIo({ [input.registry]: registry });
    const onLocal = await createProject({ ...input, local: true, migrations: "db" }, local.io);
    expect(onLocal.ok).toBe(true);
    expect(local.calls.some(({ args }) => args[1] === "list")).toBe(false);
    expect(local.calls.flatMap(({ args }) => args).filter(arg => arg.endsWith(".sql"))).toEqual([
      "db/game/0001_init.sql",
      "db/game/0002_honest_ends.sql",
      "db/shared/0001_init.sql"
    ]);
  });
});

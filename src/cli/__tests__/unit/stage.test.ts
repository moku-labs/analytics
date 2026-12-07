import { describe, expect, it } from "vitest";
import { defineSchema } from "../../../protocol";
import { usage } from "../../commands";
import { createProject, deleteProject, registerSchema, stageProblem } from "../../project";
import type { CliIo, CreateProjectInput } from "../../types";

const path = "analytics.projects.json";

/** The stages the rule refuses: capitals, a space, nothing, 33 characters, and object-member names. */
const refused = ["Prod", "a b", "", "a".repeat(33), "toString", "valueOf", "__proto__"];

/**
 * A fake io over one registry that holds `memory-missing` in every stage given, so a command that
 * got past the stage check would find its project and run.
 *
 * @param stages - The stages the registry holds the project in.
 * @returns The io and what it saw.
 */
function fakeIo(stages: string[]) {
  const calls: string[][] = [];
  const writes: string[] = [];
  const entry = {
    project: "mm7k2",
    name: "memory-missing",
    database: "memoryMissing",
    d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" },
    stages
  };
  const files = new Map([[path, JSON.stringify({ projects: [entry], timeKeys: {} })]]);
  const reads: string[] = [];
  const io: CliIo = {
    run: async (_command, args) => {
      calls.push([...args]);
      return { code: 0, stdout: "[]" };
    },
    read: async file => {
      reads.push(file);
      const text = files.get(file);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    write: async file => {
      writes.push(file);
    },
    print: () => {}
  };
  return { io, calls, writes, reads };
}

const create: CreateProjectInput = {
  name: "memory-missing",
  stage: "production",
  budget: 30_000,
  plan: "free",
  auditDays: 90,
  registry: path,
  shared: "console",
  apps: ["studio.kitto.memorymissing"]
};

describe("stageProblem", () => {
  // Catches a pattern that is too loose or too strict: capitals, a space, an empty name, 33
  // characters and `_` are refused; 1 and 32 characters, digits, a hyphen and the two stages of
  // the contract pass; `constructor` matches the pattern.
  it("accepts 1 to 32 characters of a-z 0-9 and hyphen, and says why for anything else", () => {
    for (const stage of ["production", "local", "a", "a".repeat(32), "pr-3", "constructor"]) {
      expect(stageProblem(stage), stage).toBeUndefined();
    }
    for (const stage of refused) {
      expect(stageProblem(stage), stage).toBe(
        `${JSON.stringify(stage)} is not a stage name (1 to 32 characters of a-z 0-9 -)`
      );
    }
  });
});

describe("a stage the rule refuses", () => {
  // Catches a check that comes after the registry read, a command or a write, or that is left out
  // of one of the three commands, or that `--local` skips.
  it.each(
    refused
  )("is refused by create, delete and register before anything runs (%j)", async stage => {
    const problem = stageProblem(stage);
    for (const local of [false, true]) {
      const made = fakeIo([stage, "local"]);
      expect(await createProject({ ...create, stage, local }, made.io)).toEqual({
        ok: false,
        error: problem
      });
      const gone = fakeIo([stage, "local"]);
      const deleted = await deleteProject(
        {
          name: "memory-missing",
          confirm: "memory-missing",
          stage,
          registry: path,
          shared: "console",
          local
        },
        gone.io
      );
      expect(deleted).toEqual({ ok: false, error: problem });
      const stored = fakeIo([stage, "local"]);
      const registered = await registerSchema(
        {
          project: "mm7k2",
          schema: defineSchema({ version: "1-0-0", offers: ["starter"] }),
          stage,
          registry: path,
          shared: "console",
          local
        },
        stored.io
      );
      expect(registered).toEqual({ ok: false, error: problem });
      for (const seen of [made, gone, stored]) {
        expect(seen.calls).toEqual([]);
        expect(seen.writes).toEqual([]);
        expect(seen.reads).toEqual([]);
      }
    }
  });

  // Catches a usage text that says nothing about what `--stage` takes.
  it("is described in the usage text", () => {
    expect(usage).toContain("--stage: 1 to 32 characters of a-z 0-9 and -");
  });
});

import { createBrandConsole } from "@moku-labs/common/cli";
import { describe, expect, it } from "vitest";
import { type BinIo, main } from "../../../bin";

const registryPath = "analytics.projects.json";
const registryText = JSON.stringify({
  projects: [
    {
      project: "mm7k2",
      name: "memory-missing",
      database: "memoryMissing",
      d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" },
      stages: ["production", "staging", "local"]
    }
  ],
  timeKeys: {}
});

/**
 * The bin over an in-memory registry: what it ran and wrote, and what it printed.
 *
 * @param fails - Whether Wrangler exits 1.
 * @returns The seam, the console and the records.
 */
function setup(fails = false) {
  const out: string[] = [];
  const errors: string[] = [];
  const ui = createBrandConsole({
    write: line => out.push(line),
    writeError: line => errors.push(line),
    color: false
  });
  const files = new Map([[registryPath, registryText]]);
  const ran: string[][] = [];
  const io: BinIo = {
    read: async file => files.get(file) ?? "",
    list: async () => [],
    put: async () => ({ status: 200 }),
    env: () => undefined,
    run: async (_command, args) => {
      ran.push([...args]);
      return { code: fails ? 1 : 0, stdout: "" };
    },
    write: async (file, text) => {
      files.set(file, text);
    },
    load: async () => ({})
  };
  return { out, errors, ui, io, files, ran };
}

const line = [
  "project",
  "apps",
  "--name",
  "memory-missing",
  "--apps",
  "studio.kitto.mm, studio.kitto.mm.debug",
  "--shared",
  "console"
];

/**
 * A command line without one flag and its value.
 *
 * @param words - The command line.
 * @param flag - The flag to drop.
 * @returns The line without it.
 */
function without(words: string[], flag: string): string[] {
  const at = words.indexOf(flag);
  return [...words.slice(0, at), ...words.slice(at + 2)];
}

describe("bin: project apps", () => {
  // Catches flags not reaching setProjectApps: the ids not split on commas and trimmed, the
  // shared database or the stage of another run, and a default stage other than production.
  it("splits --apps, defaults the stage to production and exits 0 with one statement", async () => {
    const { ui, io, ran, files, errors } = setup();
    expect(await main(line, ui, io)).toBe(0);
    expect(errors).toEqual([]);
    expect(ran).toHaveLength(1);
    expect(ran[0]?.slice(0, 4)).toEqual(["d1", "execute", "console", "--remote"]);
    expect(ran[0]?.at(-1)).toBe(
      `UPDATE projects SET apps = '["studio.kitto.mm","studio.kitto.mm.debug"]' WHERE project = 'mm7k2'`
    );
    expect(files.get(registryPath)).toBe(registryText);
  });

  // Catches --stage, --registry and --local not passed on: the statement on the wrong database.
  it("passes --stage, --registry and --local", async () => {
    const staged = setup();
    expect(await main([...line, "--stage", "staging"], staged.ui, staged.io)).toBe(0);
    expect(staged.ran[0]?.slice(0, 4)).toEqual(["d1", "execute", "console-staging", "--remote"]);

    const local = setup();
    expect(await main([...line, "--stage", "staging", "--local"], local.ui, local.io)).toBe(0);
    expect(local.ran[0]?.slice(0, 4)).toEqual(["d1", "execute", "console", "--local"]);

    const other = setup();
    other.files.set("other.json", registryText.replace("mm7k2", "zz9"));
    expect(await main([...line, "--registry", "other.json"], other.ui, other.io)).toBe(0);
    expect(other.ran[0]?.at(-1)).toContain("WHERE project = 'zz9'");
  });

  // Catches a missing or blank required flag running Wrangler: usage, exit 1, nothing run.
  it("a missing name, apps or shared flag prints the usage, exits 1 and runs nothing", async () => {
    const lines = [
      without(line, "--name"),
      without(line, "--apps"),
      without(line, "--shared"),
      [...without(line, "--apps"), "--apps", "  "]
    ];
    for (const words of lines) {
      const { errors, ui, io, ran } = setup();
      expect(await main(words, ui, io), words.join(" ")).toBe(1);
      expect(errors.join("\n")).toContain("project apps --name <slug> --apps <id>[,<id>…]");
      expect(ran).toEqual([]);
    }
  });

  // Catches a refusal of setProjectApps turned into exit 0, or a list it refuses reaching Wrangler.
  it("a list the function refuses, an unknown project and a failed statement exit 1", async () => {
    const bad = setup();
    expect(await main([...without(line, "--apps"), "--apps", "a,b,a"], bad.ui, bad.io)).toBe(1);
    expect(bad.errors.join("\n")).toContain(`moku-analytics: "a" is listed twice in apps`);
    expect(bad.ran).toEqual([]);

    const unknown = setup();
    const named = [...without(line, "--name"), "--name", "no-such"];
    expect(await main(named, unknown.ui, unknown.io)).toBe(1);
    expect(unknown.errors.join("\n")).toContain("no-such is not in production");
    expect(unknown.ran).toEqual([]);

    const failing = setup(true);
    expect(await main(line, failing.ui, failing.io)).toBe(1);
    expect(failing.errors.join("\n")).toContain("moku-analytics: set the apps failed (exit 1)");
  });

  // Catches the usage text without the new command.
  it("--help lists project apps", async () => {
    const { out, ui, io } = setup();
    expect(await main(["--help"], ui, io)).toBe(0);
    expect(out.join("\n")).toContain("moku-analytics project apps --name <slug>");
  });
});

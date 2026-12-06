import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBrandConsole } from "@moku-labs/common/cli";
import { describe, expect, it } from "vitest";
import { type BinIo, main, nodeIo } from "../../../bin";
import { defineSchema } from "../../../protocol";

const registryPath = "analytics.projects.json";
const registryText = JSON.stringify({
  projects: [
    {
      project: "mm7k2",
      name: "memory-missing",
      database: "memoryMissing",
      d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" },
      stages: ["production", "staging"]
    }
  ],
  timeKeys: { production: "KEY", staging: "KEY2" }
});

/**
 * The bin over in-memory files: what it ran, wrote and loaded, and what it printed.
 *
 * @param options - What the seam answers.
 * @param options.loaded - The module `load` resolves.
 * @param options.fails - The first words of the Wrangler command that exits 1.
 * @returns The seam, the console and the records.
 */
function setup(options: { loaded?: unknown; fails?: string } = {}) {
  const out: string[] = [];
  const errors: string[] = [];
  const ui = createBrandConsole({
    write: line => out.push(line),
    writeError: line => errors.push(line),
    color: false
  });
  const files = new Map([[registryPath, registryText]]);
  const ran: string[][] = [];
  const loads: string[] = [];
  const io: BinIo = {
    read: async file => {
      const text = files.get(file);
      if (text === undefined) throw new Error(`ENOENT: ${file}`);
      return text;
    },
    list: async () => [],
    put: async () => ({ status: 200 }),
    env: () => undefined,
    run: async (_command, args) => {
      ran.push([...args]);
      const failed = options.fails !== undefined && args.join(" ").startsWith(options.fails);
      return { code: failed ? 1 : 0, stdout: args[1] === "list" ? "[]" : "" };
    },
    write: async (file, text) => {
      files.set(file, text);
    },
    load: async file => {
      loads.push(file);
      return options.loaded;
    }
  };
  return { out, errors, ui, io, files, ran, loads };
}

const create = [
  "project",
  "create",
  "--name",
  "space-cat",
  "--stage",
  "staging",
  "--budget",
  "30000",
  "--plan",
  "paid",
  "--audit-days",
  "90",
  "--shared",
  "console",
  "--apps",
  "studio.kitto.spacecat,studio.kitto.spacecat.debug"
];

describe("bin: project create", () => {
  // Catches a flag read into the wrong input field: a budget that is text, a plan that is not
  // passed, the stage of another run, or a registry that is not the one named.
  it("reaches createProject with the parsed flags, and prints the values it makes", async () => {
    const { out, errors, ui, io, ran, files } = setup();
    const code = await main([...create, "--registry", "other.json"], ui, io);
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(ran[0]).toEqual(["d1", "create", "space-cat-staging", "--jurisdiction=eu"]);
    const insert = ran.find(args => args.includes("console-staging"))?.at(-1) ?? "";
    expect(insert).toContain(`"auditDays":90`);
    expect(insert).toContain(`"maxBytes":8000000000`);
    expect(insert).toContain(", 30000, ");
    expect(insert).toMatch(/, '\["studio\.kitto\.spacecat","studio\.kitto\.spacecat\.debug"\]'\)$/);
    expect(JSON.parse(files.get("other.json") ?? "{}").projects[0].name).toBe("space-cat");
    expect(out.some(line => line.startsWith("build key"))).toBe(true);
  });

  // Catches the optional flags dropped: the worker of the secret, the migrations folder, and the
  // defaults of the stage and the registry the contract names.
  it("passes --worker and --migrations, and defaults the stage and the registry", async () => {
    const flags = ["project", "create", "--name", "space-cat", "--budget", "100", "--plan", "free"];
    const rest = ["--audit-days", "30", "--shared", "console", "--apps", "studio.kitto.spacecat"];
    const plain = setup();
    expect(await main([...flags, ...rest], plain.ui, plain.io)).toBe(0);
    expect(plain.ran.find(args => args[1] === "create")).toEqual([
      "d1",
      "create",
      "space-cat",
      "--jurisdiction=eu"
    ]);
    expect(plain.files.get(registryPath)).toContain("space-cat");

    // A stage with no time key yet stores the private one on the named worker of that stage.
    const named = setup();
    expect(
      await main(
        [...flags, ...rest, "--stage", "preview", "--worker", "console"],
        named.ui,
        named.io
      )
    ).toBe(0);
    expect(named.ran.find(args => args[0] === "secret")).toEqual([
      "secret",
      "put",
      "ANALYTICS_TIME_KEY",
      "--name",
      "console-preview"
    ]);

    const local = setup();
    const withFolder = [...flags, ...rest, "--local", "--migrations", "db"];
    expect(await main(withFolder, local.ui, local.io)).toBe(0);
    expect(local.ran.flat()).toContain("db/game/0001_init.sql");
  });

  // Catches ids split on something else than commas or left with the spaces around them, and
  // lists refused by createProject (five ids, a repeat, a space inside) reaching a command.
  it("trims each id of --apps and runs nothing for a list createProject refuses", async () => {
    const spaced = setup();
    const words = [...without(create, "--apps"), "--apps", " studio.kitto.a , studio.kitto.b "];
    expect(await main(words, spaced.ui, spaced.io)).toBe(0);
    const insert = spaced.ran.find(args => args.includes("console-staging"))?.at(-1) ?? "";
    expect(insert).toContain(`'["studio.kitto.a","studio.kitto.b"]'`);

    for (const list of ["a,b,c,d,e", "a,b,a", "a b"]) {
      const refused = setup();
      const bad = [...without(create, "--apps"), "--apps", list];
      expect(await main(bad, refused.ui, refused.io), list).toBe(1);
      expect(refused.errors.join("\n")).toContain("moku-analytics:");
      expect(refused.ran).toEqual([]);
      expect(refused.files.get(registryPath)).toBe(registryText);
    }
  });

  // Catches a usage text that hides the new flag or does not say which id goes first.
  it("the usage names --apps and says the release id goes first", async () => {
    const { errors, ui, io } = setup();
    expect(await main(without(create, "--apps"), ui, io)).toBe(1);
    const text = errors.join("\n");
    expect(text).toContain("--apps <id>[,<id>…]");
    expect(text).toContain("the release id goes first");
  });

  // Catches a failed step that exits 0: the game's build would go on with no database.
  it("a failed step prints the problem and exits 1", async () => {
    const { errors, ui, io } = setup({ fails: "d1 create" });
    expect(await main(create, ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("moku-analytics: create the database failed (exit 1)");
  });
});

describe("bin: project list", () => {
  // Catches a list that prints nothing for a filled registry, runs wrangler, or ignores --local.
  it("prints a row per stage with no command, says so for an empty registry, and honours --local", async () => {
    const { out, ui, io, ran } = setup();
    expect(await main(["project", "list"], ui, io)).toBe(0);
    expect(out).toEqual([
      "memory-missing\tmm7k2\tproduction\tmemoryMissing",
      "memory-missing\tmm7k2\tstaging\tmemoryMissing"
    ]);
    expect(ran).toEqual([]);

    const local = setup();
    expect(await main(["project", "list", "--local"], local.ui, local.io)).toBe(0);
    expect(local.out.join("\n")).toContain("no projects");
    expect(local.out.join("\n")).not.toContain("memory-missing");

    const none = setup();
    expect(await main(["project", "list", "--registry", "none.json"], none.ui, none.io)).toBe(0);
    expect(none.out.join("\n")).toContain("no projects");
  });
});

describe("bin: project delete", () => {
  const base = ["project", "delete", "--name", "memory-missing", "--stage", "staging"];
  const shared = ["--shared", "console"];

  // Catches a delete that goes ahead without the name confirmed: a typo in the confirmation or no
  // confirmation at all must delete nothing and write nothing.
  it("deletes nothing without --confirm equal to the name", async () => {
    const wrong = setup();
    expect(await main([...base, ...shared, "--confirm", "memory"], wrong.ui, wrong.io)).toBe(1);
    expect(wrong.errors.join("\n")).toContain("confirm must equal");
    const missing = setup();
    expect(await main([...base, ...shared], missing.ui, missing.io)).toBe(1);
    expect(missing.errors.join("\n")).toContain("usage:");
    for (const run of [wrong, missing]) {
      expect(run.ran).toEqual([]);
      expect(run.files.get(registryPath)).toBe(registryText);
    }
  });

  // Catches the flags not reaching deleteProject: the stage, the shared database and --local.
  it("reaches deleteProject with the stage and the shared database, and with --local only the local D1", async () => {
    const { ui, io, ran, files } = setup();
    const confirmed = [...base, ...shared, "--confirm", "memory-missing"];
    expect(await main(confirmed, ui, io)).toBe(0);
    expect(ran.map(args => args.slice(0, 3))).toEqual([
      ["d1", "execute", "console-staging"],
      ["d1", "execute", "console-staging"],
      ["d1", "execute", "console-staging"],
      ["d1", "delete", "memory-missing-staging"]
    ]);
    expect(JSON.parse(files.get(registryPath) ?? "{}").projects[0].stages).toEqual(["production"]);

    const refused = setup();
    expect(await main([...confirmed, "--local"], refused.ui, refused.io)).toBe(1);
    expect(refused.errors.join("\n")).toContain("memory-missing is not in local");
    expect(refused.ran).toEqual([]);

    const local = setup();
    local.files.set(registryPath, registryText.replace(`"staging"]`, `"staging","local"]`));
    expect(await main([...confirmed, "--local"], local.ui, local.io)).toBe(0);
    expect(local.ran.map(args => args.slice(0, 4))).toEqual([
      ["d1", "execute", "console", "--local"],
      ["d1", "execute", "console", "--local"],
      ["d1", "execute", "console", "--local"]
    ]);
  });
});

describe("bin: schema register", () => {
  const schema = defineSchema({ version: "1-0-0", offers: ["starter"] });
  const line = [
    "schema",
    "register",
    "--project",
    "mm7k2",
    "--stage",
    "staging",
    "--shared",
    "console",
    "--schema",
    "game.schema.mjs"
  ];

  // Catches the module's default export not reaching registerSchema: the wrong export, or a path
  // that is not the one named.
  it("loads the module, takes its default export and stores it on the stage's shared database", async () => {
    const { ui, io, ran, loads } = setup({ loaded: { default: schema } });
    expect(await main(line, ui, io)).toBe(0);
    expect(loads).toEqual(["game.schema.mjs"]);
    expect(ran).toHaveLength(1);
    expect(ran[0]?.slice(0, 4)).toEqual(["d1", "execute", "console-staging", "--remote"]);
    expect(ran[0]?.at(-1)).toContain("VALUES ('mm7k2', '1-0-0', ");
  });

  // Catches a default stage other than production for `schema register` and `project delete`: a
  // schema stored, or a database deleted, on the staging side when the flag was left out.
  it("without --stage both commands act on production", async () => {
    const stored = setup({ loaded: { default: schema } });
    expect(await main(without(line, "--stage"), stored.ui, stored.io)).toBe(0);
    expect(stored.ran[0]?.slice(0, 4)).toEqual(["d1", "execute", "console", "--remote"]);

    const deleted = setup();
    const destroy = ["project", "delete", "--name", "memory-missing", "--shared", "console"];
    expect(await main([...destroy, "--confirm", "memory-missing"], deleted.ui, deleted.io)).toBe(0);
    expect(deleted.ran.at(-1)).toEqual(["d1", "delete", "memory-missing", "-y"]);
  });

  // Catches a module with no default export, or one that throws, storing an empty schema or
  // escaping as a stack trace: both exit 1 with a line and run nothing.
  it("a module with no default export, or one that fails to load, exits 1 and stores nothing", async () => {
    const bare = setup({ loaded: { schema } });
    expect(await main(line, bare.ui, bare.io)).toBe(1);
    expect(bare.errors.join("\n")).toContain("game.schema.mjs has no default export");
    const broken = setup();
    broken.io.load = async () => {
      throw new Error("Cannot find module");
    };
    expect(await main(line, broken.ui, broken.io)).toBe(1);
    expect(broken.errors.join("\n")).toContain("moku-analytics: Cannot find module");
    expect(bare.ran.length + broken.ran.length).toBe(0);
  });

  // Catches a default export that is not a schema (a string, a null, an object with no version)
  // taken as one: it would reach registerSchema, and the bin would store a row for it.
  it("a default export that is not a schema exits 1, says so and stores nothing", async () => {
    // `null` as a module a JSON file would give, so no `null` literal is written.
    const nothing: unknown = JSON.parse("null");
    for (const loaded of [{ default: "x" }, { default: nothing }, { default: { version: 1 } }]) {
      const run = setup({ loaded });
      expect(await main(line, run.ui, run.io), JSON.stringify(loaded)).toBe(1);
      expect(run.errors.join("\n")).toContain(
        "game.schema.mjs has no default export that is a schema"
      );
      expect(run.ran).toEqual([]);
    }
  });

  // Catches a schema with problems stored: the refusal comes from registerSchema and the bin only
  // prints it.
  it("a schema with problems is refused with its problems and stores nothing", async () => {
    const { errors, ui, io, ran } = setup({
      loaded: { default: defineSchema({ version: "one" }) }
    });
    expect(await main(line, ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("the schema has 1 problem(s)");
    expect(ran).toEqual([]);
  });
});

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

describe("bin: a missing or malformed flag runs nothing", () => {
  const register = [
    "schema",
    "register",
    "--project",
    "mm7k2",
    "--shared",
    "console",
    "--schema",
    "game.schema.mjs"
  ];
  const destroy = [
    "project",
    "delete",
    "--name",
    "memory-missing",
    "--shared",
    "console",
    "--confirm",
    "memory-missing"
  ];

  // Catches a subcommand that starts with a flag missing or malformed: a create with no budget
  // (the admin's decision), a plan that is not free or paid, an audit period that is not a whole
  // number of days, and the required name of each command.
  it("each usage error prints the usage, exits 1 and runs, writes and loads nothing", async () => {
    const lines = [
      without(create, "--budget"),
      without(create, "--plan"),
      without(create, "--audit-days"),
      without(create, "--shared"),
      without(create, "--name"),
      [...without(create, "--plan"), "--plan", "gold"],
      [...without(create, "--budget"), "--budget", "-5"],
      [...without(create, "--budget"), "--budget", "1.5"],
      [...without(create, "--audit-days"), "--audit-days", "0"],
      without(create, "--apps"),
      [...without(create, "--apps"), "--apps", ""],
      [...without(create, "--apps"), "--apps", "  "],
      without(destroy, "--name"),
      without(destroy, "--shared"),
      without(register, "--project"),
      without(register, "--shared"),
      without(register, "--schema")
    ];
    for (const words of lines) {
      const { errors, ui, io, ran, files, loads } = setup();
      expect(await main(words, ui, io), words.join(" ")).toBe(1);
      expect(errors.join("\n")).toContain("usage:");
      expect(ran).toEqual([]);
      expect(loads).toEqual([]);
      expect(files.get(registryPath)).toBe(registryText);
    }
  });

  // Catches a usage text that does not name the new subcommands, and a typo of one of them
  // running another.
  it("the usage lists the four subcommands, and an unknown subcommand is refused", async () => {
    const { errors, ui, io, ran } = setup();
    expect(await main(["project", "remove"], ui, io)).toBe(1);
    expect(await main(["schema", "list"], ui, io)).toBe(1);
    const text = errors.join("\n");
    for (const name of ["project create", "project list", "project delete", "schema register"]) {
      expect(text).toContain(name);
    }
    expect(ran).toEqual([]);
  });
});

describe("bin: the real seam", () => {
  // Catches a seam that writes the registry to the wrong place, imports another file than the one
  // named, or does not hand the command and its arguments to the launcher and return its output.
  // The launcher is this process's own executable, so the test needs no `bunx` on the PATH.
  it("writes a file, imports a module's default export and runs a command", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "moku-bin-project-"));
    try {
      const io = nodeIo(process.execPath);
      const file = path.join(root, "registry.json");
      await io.write(file, "{}");
      expect(readFileSync(file, "utf8")).toBe("{}");

      const module = path.join(root, "schema.mjs");
      writeFileSync(module, "export default { version: '1-0-0' };");
      expect(await io.load(module)).toMatchObject({ default: { version: "1-0-0" } });

      const printed = await io.run("-e", [
        "process.stdout.write(process.argv.slice(1).join())",
        "a",
        "b"
      ]);
      expect(printed).toEqual({ code: 0, stdout: "a,b" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

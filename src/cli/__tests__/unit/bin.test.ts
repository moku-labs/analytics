import { readFileSync } from "node:fs";
import { createBrandConsole } from "@moku-labs/common/cli";
import { describe, expect, it } from "vitest";
import { type BinIo, main } from "../../../bin";
import { defineSchema, fieldsOf, schemaData } from "../../../protocol";

const schema = defineSchema({ version: "1-0-0", offers: ["starter"] });
const fixture = readFileSync(new URL("../fixtures/game.js.map", import.meta.url), "utf8");

/** A branded console that writes into arrays, and a seam over in-memory files. */
function setup(env: Record<string, string> = {}) {
  const out: string[] = [];
  const errors: string[] = [];
  const ui = createBrandConsole({
    write: line => out.push(line),
    writeError: line => errors.push(line),
    color: false
  });
  const puts: string[] = [];
  const io: BinIo = {
    read: async path => (path === "schema.json" ? JSON.stringify(schemaData(schema)) : fixture),
    list: async () => ["maps/game.js.map"],
    put: async url => {
      puts.push(url);
      return { status: 200 };
    },
    env: name => env[name],
    run: async () => ({ code: 0, stdout: "" }),
    write: async () => {},
    load: async () => ({})
  };
  return { out, errors, ui, io, puts };
}

describe("bin: fields prints the list through the branded console", () => {
  // Catches a bin that prints with console.log around the brand, drops rows, or reads the schema
  // file as anything but the stored schema data.
  it("prints one line per field of the schema file and exits 0", async () => {
    const { out, ui, io } = setup();
    expect(await main(["fields", "--schema", "schema.json"], ui, io)).toBe(0);
    expect(out).toEqual(
      fieldsOf(schema).map(row => `${row.where}.${row.field}\t${row.kind}\t${row.note}`)
    );
  });

  // Catches a bin that exits 0 on a typo, or a missing flag read as an empty path.
  it("an unknown command or a missing flag exits 1 with an error line", async () => {
    const unknown = setup();
    expect(await main(["field"], unknown.ui, unknown.io)).toBe(1);
    expect(unknown.errors.join("\n")).toContain("moku-analytics");
    const missing = setup();
    expect(await main(["fields"], missing.ui, missing.io)).toBe(1);
    expect(missing.out).toEqual([]);
  });
});

describe("bin: failures are printed, never thrown", () => {
  // Catches a bin that lets a missing or garbled schema file escape as an unhandled rejection
  // (a stack trace in the build log and no exit code) instead of one error line and exit 1.
  it("fields on an unreadable file, or on one that is not JSON, prints one line and exits 1", async () => {
    const unreadable = setup();
    unreadable.io.read = async path => {
      throw new Error(`ENOENT: ${path}`);
    };
    expect(await main(["fields", "--schema", "missing.json"], unreadable.ui, unreadable.io)).toBe(
      1
    );
    expect(unreadable.errors.join("\n")).toContain("moku-analytics: ENOENT: missing.json");

    const garbled = setup();
    garbled.io.read = async () => "not json {";
    expect(await main(["fields", "--schema", "schema.json"], garbled.ui, garbled.io)).toBe(1);
    expect(garbled.errors).toHaveLength(1);
    expect(garbled.errors[0]).toContain("moku-analytics:");
    expect(garbled.out).toEqual([]);
  });

  // Catches an upload whose failure (a server refusal, here a rejected map) exits 0, so the
  // game's build goes on with no maps stored.
  it("sourcemaps upload prints the error of a failed upload and exits 1", async () => {
    const key = "s3cr3t-build-key";
    const failing = setup({ MOKU_ANALYTICS_BUILD_KEY: key });
    failing.io.put = async () => ({ status: 401 });
    const code = await main(
      [
        "sourcemaps",
        "upload",
        "--project",
        "mm7k2",
        "--build",
        "31",
        "--platform",
        "web",
        "--dir",
        "maps"
      ],
      failing.ui,
      failing.io
    );
    expect(code).toBe(1);
    expect(failing.errors).toHaveLength(1);
    expect(failing.errors[0]).toContain("moku-analytics: game.js: the server answered 401");
    expect(failing.errors[0]).not.toContain(key);
    expect(failing.out).toEqual([]);
  });
});

describe("bin: sourcemaps upload", () => {
  // Catches the key printed into a build log, a build number passed as text, a wrong platform
  // sent to the server, and an upload without the key.
  it("reads the build key from the environment, never prints it, and checks the flags", async () => {
    const key = "s3cr3t-build-key";
    const args = ["sourcemaps", "upload", "--project", "mm7k2", "--build", "31"];
    const ok = setup({ MOKU_ANALYTICS_BUILD_KEY: key });
    const code = await main(
      [...args, "--platform", "web", "--dir", "maps", "--endpoint", "https://analytics.test"],
      ok.ui,
      ok.io
    );
    expect(code).toBe(0);
    expect(ok.puts).toEqual(["https://analytics.test/v1/sourcemaps/mm7k2/31/web/game.js"]);
    expect([...ok.out, ...ok.errors].join("\n")).not.toContain(key);

    const noKey = setup();
    expect(await main([...args, "--platform", "web", "--dir", "maps"], noKey.ui, noKey.io)).toBe(1);
    const badPlatform = setup({ MOKU_ANALYTICS_BUILD_KEY: key });
    expect(
      await main([...args, "--platform", "tv", "--dir", "maps"], badPlatform.ui, badPlatform.io)
    ).toBe(1);
    expect(noKey.puts.length + badPlatform.puts.length).toBe(0);
  });
});

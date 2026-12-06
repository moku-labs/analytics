import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBrandConsole } from "@moku-labs/common/cli";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BinIo, main } from "../../../bin";
import { defineSchema, fieldsOf, schemaData } from "../../../protocol";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A branded console that writes into arrays. */
function consoleOf() {
  const out: string[] = [];
  const errors: string[] = [];
  const ui = createBrandConsole({
    write: line => out.push(line),
    writeError: line => errors.push(line),
    color: false
  });
  return { out, errors, ui };
}

/** A seam whose files, listing and network are never reached. */
function idleIo(patch: Partial<BinIo> = {}): BinIo {
  return {
    read: async () => "",
    list: async () => [],
    put: async () => ({ status: 200 }),
    env: () => "bk",
    run: async () => ({ code: 0, stdout: "" }),
    write: async () => {},
    load: async () => ({}),
    ...patch
  };
}

const args = ["sourcemaps", "upload", "--project", "mm7k2", "--dir", "maps"];

describe("bin: refused command lines", () => {
  // Catches an upload that starts with a build that is not a whole number of 0 or more, with no
  // platform, or with no project: each must stop at the usage line before any file is read.
  it("refuses a missing or invalid build, a missing platform and a missing project, reading nothing", async () => {
    const reads: string[] = [];
    const io = idleIo({
      list: async dir => {
        reads.push(dir);
        return [];
      }
    });
    const cases = [
      [...args, "--platform", "web"],
      [...args, "--platform", "web", "--build", "abc"],
      [...args, "--platform", "web", "--build", "-1"],
      [...args, "--platform", "web", "--build", "1.5"],
      [...args, "--build", "3"],
      ["sourcemaps", "upload", "--dir", "maps", "--platform", "web", "--build", "3"],
      ["sourcemaps", "upload", "--project", "mm7k2", "--platform", "web", "--build", "3"]
    ];
    for (const line of cases) {
      const { errors, ui } = consoleOf();
      expect(await main(line, ui, io), line.join(" ")).toBe(1);
      expect(errors.join("\n")).toContain("usage:");
    }
    expect(reads).toEqual([]);
    const zero = consoleOf();
    expect(await main([...args, "--platform", "web", "--build", "0"], zero.ui, io)).toBe(0);
    expect(reads).toEqual(["maps"]);
  });

  // Catches a thrown value that is not an Error escaping the bin, or printing nothing.
  it("prints a failure that is not an Error as `failed` and exits 1", async () => {
    const { errors, ui } = consoleOf();
    const io = idleIo({
      read: async () => {
        throw "disk gone";
      }
    });
    expect(await main(["fields", "--schema", "schema.json"], ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("moku-analytics: failed");
  });

  // Catches a subcommand typo (`sourcemaps push`) falling through to the upload.
  it("an unknown subcommand of sourcemaps is an unknown command", async () => {
    const { errors, ui } = consoleOf();
    expect(await main(["sourcemaps", "push", ...args.slice(2)], ui, idleIo())).toBe(1);
    expect(errors.join("\n")).toContain("unknown command");
  });
});

describe("bin: the real files, network and environment", () => {
  // Catches a default seam that reads the wrong file, lists only the top folder, sends a body the
  // server cannot read, or takes the build key from anywhere but the environment.
  it("reads --schema from disk, lists the maps of --dir recursively and PUTs each over HTTP with the key from the environment", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "moku-bin-"));
    const seen: {
      method: string | undefined;
      url: string | undefined;
      auth: string | undefined;
      size: number;
    }[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen.push({
          method: request.method,
          url: request.url,
          auth: request.headers.authorization,
          size: Buffer.concat(chunks).length
        });
        response.statusCode = 200;
        response.end("{}");
      });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const fixture = new URL("../fixtures/game.js.map", import.meta.url);
      mkdirSync(path.join(root, "maps", "nested"), { recursive: true });
      copyFileSync(fixture, path.join(root, "maps", "game.js.map"));
      copyFileSync(fixture, path.join(root, "maps", "nested", "extra.js.map"));
      writeFileSync(path.join(root, "maps", "readme.txt"), "not a map");
      const schema = defineSchema({ version: "1-0-0", offers: ["starter"] });
      const schemaFile = path.join(root, "schema.json");
      writeFileSync(schemaFile, JSON.stringify(schemaData(schema)));

      const listed = consoleOf();
      expect(await main(["fields", "--schema", schemaFile], listed.ui)).toBe(0);
      expect(listed.out).toEqual(
        fieldsOf(schema).map(row => `${row.where}.${row.field}\t${row.kind}\t${row.note}`)
      );

      vi.stubEnv("MOKU_ANALYTICS_BUILD_KEY", "bk-from-env");
      const { port } = server.address() as AddressInfo;
      const uploaded = consoleOf();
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
          path.join(root, "maps"),
          "--endpoint",
          `http://127.0.0.1:${port}`
        ],
        uploaded.ui
      );
      expect(code).toBe(0);
      expect(seen.map(request => request.url).toSorted()).toEqual([
        "/v1/sourcemaps/mm7k2/31/web/extra.js",
        "/v1/sourcemaps/mm7k2/31/web/game.js"
      ]);
      expect(seen.every(request => request.method === "PUT" && request.size > 0)).toBe(true);
      expect(seen.every(request => request.auth === "Bearer bk-from-env")).toBe(true);
      expect(uploaded.out.join("\n")).not.toContain("bk-from-env");

      vi.stubEnv("MOKU_ANALYTICS_BUILD_KEY", "");
      const keyless = consoleOf();
      const refused = await main(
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
          path.join(root, "maps")
        ],
        keyless.ui
      );
      expect(refused).toBe(1);
      expect(keyless.errors.join("\n")).toContain("MOKU_ANALYTICS_BUILD_KEY");
      expect(seen).toHaveLength(2);
    } finally {
      await new Promise(resolve => server.close(resolve));
      rmSync(root, { recursive: true, force: true });
    }
  });
});

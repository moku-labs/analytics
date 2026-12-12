import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Rolldown } from "tsdown";
import { describe, expect, it } from "vitest";
import * as root from "../../src/index";
import config from "../../tsdown.config";

// The runtime names the root entry `@moku-labs/analytics` promises (spec 01 function table,
// spec 04 `keptAt`, `isCrash`, `bucketOf`, `edgeOf`).
const rootNames = [
  "base64url",
  "bucketOf",
  "checkPacket",
  "defaultSwitches",
  "defineSchema",
  "edgeOf",
  "emptySchema",
  "factsOf",
  "families",
  "fieldsOf",
  "fromBase64url",
  "hmacSha256",
  "isCommit",
  "isCrash",
  "isPacket",
  "isStateText",
  "keptAt",
  "limits",
  "sameSignature",
  "schemaData",
  "schemaFrom",
  "schemaProblems",
  "sha256",
  "sign",
  "utf8"
];

describe("root entry", () => {
  it("exports exactly the names of the protocol, none missing and none extra", () => {
    expect(Object.keys(root).toSorted()).toEqual(rootNames.toSorted());
  });

  it("exports every name as a defined value", () => {
    for (const [name, value] of Object.entries(root)) {
      expect(value, name).toBeDefined();
    }
  });
});

describe('grep -r "@moku-labs" src/protocol finds nothing', () => {
  const folder = fileURLToPath(new URL("../../src/protocol", import.meta.url));
  const sources = readdirSync(folder)
    .filter(file => file.endsWith(".ts"))
    .map(file => ({ file, text: readFileSync(path.join(folder, file), "utf8") }));

  // Catches an import that would pull an engine or a worker into the other side, or a runtime
  // global that one of the two hosts lacks.
  it("no source file imports a package or node:, or uses crypto, window or document", () => {
    expect(sources.length).toBeGreaterThan(5);
    for (const { file, text } of sources) {
      expect(text, file).not.toMatch(/@moku-labs/);
      expect(text, file).not.toMatch(
        /^(?:import\s*["'](?!\.)|(?:import|export)\s[^;=]*\bfrom\s*["'](?!\.))/m
      );
      expect(text, file).not.toMatch(/\b(crypto|window|document|globalThis|navigator)\s*\./);
      expect(text, file).not.toMatch(/new TextEncoder/);
    }
  });
});

// The peer boundaries of the three entries, checked on a fresh in-memory bundle made with the
// entries and externals of `tsdown.config.ts`, so the unit run never reads a stale `dist/`.
const configs = Array.isArray(config) ? config : [config];

/**
 * The code of an entry bundled as `bun run build` bundles it.
 *
 * @param name - The entry name in `tsdown.config.ts`.
 * @returns The ESM code of every chunk.
 */
async function bundled(name: string): Promise<string> {
  const options = configs.find(
    entry => typeof entry.entry === "object" && !Array.isArray(entry.entry) && name in entry.entry
  );
  const input = (options?.entry as Record<string, string> | undefined)?.[name] ?? "";
  const external = options?.external as Rolldown.ExternalOption | undefined;
  const bundle = await Rolldown.rolldown({
    input,
    ...(external ? { external } : {}),
    logLevel: "silent"
  });
  const { output } = await bundle.generate({ format: "esm" });
  await bundle.close();
  return output.map(chunk => (chunk.type === "chunk" ? chunk.code : "")).join("\n");
}

describe("dist: the entries keep their peer boundaries", () => {
  // Catches the root entry pulling a package: it must load in a game and in a worker alike.
  it("index imports nothing", async () => {
    const code = await bundled("index");
    expect(code).toContain("checkPacket");
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/\brequire\(/);
  });

  // Catches server code or a node module in the game bundle.
  it("game has no @moku-labs/worker and no node:", async () => {
    const code = await bundled("game");
    expect(code).toContain("@moku-labs/game");
    expect(code).not.toContain("@moku-labs/worker");
    expect(code).not.toMatch(/["']node:/);
  });

  // Catches the engine, the renderer or a node module in the worker bundle.
  it("server has no @moku-labs/game, no pixi and no node:", async () => {
    const code = await bundled("server");
    expect(code).toContain("@moku-labs/worker");
    expect(code).not.toContain("@moku-labs/game");
    expect(code).not.toMatch(/pixi/i);
    expect(code).not.toMatch(/["']node:/);
  });
});

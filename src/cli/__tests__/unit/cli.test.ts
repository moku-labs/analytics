import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileMap, uploadMaps } from "../../sourcemaps";
import type { UploadIo } from "../../types";

const fixture = readFileSync(new URL("../fixtures/game.js.map", import.meta.url), "utf8");
const buildKey = "s3cr3t-build-key-never-printed";

/** An upload seam over in-memory map files that records every `PUT` and every printed line. */
function seam(files: Record<string, string>, status = 200) {
  const puts: { url: string; body: Uint8Array; headers: Readonly<Record<string, string>> }[] = [];
  const printed: string[] = [];
  const io: UploadIo = {
    run: async () => ({ code: 0, stdout: "" }),
    read: async path => files[path] ?? "",
    write: async () => {},
    print: line => printed.push(line),
    list: async () => Object.keys(files),
    put: async (url, body, headers) => {
      puts.push({ url, body, headers });
      return { status };
    }
  };
  return { io, puts, printed };
}

const input = {
  endpoint: "https://analytics.test/",
  project: "mm7k2",
  build: 31,
  platform: "android" as const,
  dir: "dist/maps",
  buildKey
};

describe("cli", () => {
  // Catches a key in the output (build logs are kept and shared), a request that is not the
  // compiled file, and a wrong route.
  it("uploadMaps sends one request per map and never prints the build key", async () => {
    const { io, puts, printed } = seam({
      "dist/maps/game.js.map": fixture,
      "dist/maps/chunks/shop.js.map": fixture
    });
    const result = await uploadMaps(input, io);

    expect(result).toEqual({
      ok: true,
      value: { files: 2, bytes: 2 * compileMap(fixture).byteLength }
    });
    expect(puts.map(put => put.url)).toEqual([
      "https://analytics.test/v1/sourcemaps/mm7k2/31/android/game.js",
      "https://analytics.test/v1/sourcemaps/mm7k2/31/android/shop.js"
    ]);
    expect(puts[0]?.headers).toEqual({
      authorization: `Bearer ${buildKey}`,
      "content-type": "application/octet-stream",
      "content-length": String(compileMap(fixture).byteLength)
    });
    expect(puts[0]?.body).toEqual(compileMap(fixture));
    expect(printed.join("\n")).not.toContain(buildKey);
    expect(printed).toHaveLength(2);
  });

  // Catches a run that reports success after the server refused a map, or that sends a map it
  // could not compile.
  it("uploadMaps stops at a map that does not compile or is refused", async () => {
    const broken = seam({ "a.js.map": "{}" });
    expect(await uploadMaps(input, broken.io)).toEqual({
      ok: false,
      error: "a.js: not a version 3 source map"
    });
    expect(broken.puts).toHaveLength(0);

    const refused = seam({ "game.js.map": fixture }, 401);
    expect(await uploadMaps(input, refused.io)).toEqual({
      ok: false,
      error: "game.js: the server answered 401"
    });
  });
});

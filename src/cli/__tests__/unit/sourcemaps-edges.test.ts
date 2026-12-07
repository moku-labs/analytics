/* oxlint-disable unicorn/no-null -- a source map may hold a `null` source */
import { describe, expect, it } from "vitest";
import {
  blockRange,
  frameAt,
  type GeneratedPosition,
  parseHeader
} from "../../../plugins/server/lookup";
import { compileMap, uploadMaps } from "../../sourcemaps";
import type { UploadIo } from "../../types";

/** The two reads of the server: the header with the index, then one block. */
function lookup(bytes: Uint8Array, at: GeneratedPosition) {
  const header = parseHeader(bytes.subarray(0, 32));
  const index = bytes.subarray(header.index.offset, header.index.offset + header.index.length);
  const range = blockRange(header, index, at);
  if (!range) return undefined;
  return frameAt(bytes.subarray(range.offset, range.offset + range.length), at);
}

/**
 * A one-mapping source map with extra fields.
 *
 * @param extra - Fields that replace or add to the map.
 * @returns The compiled lookup file.
 */
function map(extra: object) {
  return compileMap(JSON.stringify({ version: 3, sources: ["a.ts"], mappings: "AAAA", ...extra }));
}

describe("compileMap reads the shapes of a source map", () => {
  // Catches a source root joined wrongly (src//a.ts or srca.ts), a map with no `names` list that
  // throws, a segment with a name read without one, and a null source that becomes "null".
  it("puts the source root in front of each source with one slash, and reads a map with no names", () => {
    const at = { line: 1, column: 0 };
    expect(lookup(map({}), at)).toEqual({ file: "a.ts", line: 1, name: "" });
    expect(lookup(map({ sourceRoot: "src" }), at)?.file).toBe("src/a.ts");
    expect(lookup(map({ sourceRoot: "src/" }), at)?.file).toBe("src/a.ts");
    expect(lookup(map({ sourceRoot: "" }), at)?.file).toBe("a.ts");
    expect(lookup(map({ sources: [null], sourceRoot: "src" }), at)?.file).toBe("src/");
  });

  // Catches a mapping of five fields that loses its name, one of one field (a column with no
  // source) that is given a source, and a `;` that does not start the next line.
  it("reads a name when a segment has five fields, no source when it has one, and lines at ;", () => {
    const named = compileMap(
      JSON.stringify({ version: 3, sources: ["a.ts"], names: ["flip"], mappings: "AAAAA" })
    );
    expect(lookup(named, { line: 1, column: 0 })).toEqual({ file: "a.ts", line: 1, name: "flip" });
    const bare = compileMap(JSON.stringify({ version: 3, sources: ["a.ts"], mappings: "A,CAAAA" }));
    expect(lookup(bare, { line: 1, column: 0 })).toBeUndefined();
    expect(lookup(bare, { line: 1, column: 1 })).toMatchObject({ file: "a.ts" });
    const second = compileMap(
      JSON.stringify({ version: 3, sources: ["a.ts"], mappings: ";;AAAA" })
    );
    expect(lookup(second, { line: 3, column: 0 })).toMatchObject({ file: "a.ts", line: 1 });
    expect(lookup(second, { line: 1, column: 0 })).toBeUndefined();
  });

  // Catches a compiler that accepts a file that is not a map: JSON of another type, a list, the
  // wrong version, sources that are not a list, mappings that are not text.
  it("refuses JSON that is not a version 3 map, with one message", () => {
    for (const text of [
      "null",
      "5",
      "[]",
      '{"version":3,"sources":"a.ts","mappings":""}',
      '{"version":3,"sources":[],"mappings":5}',
      '{"sources":[],"mappings":""}'
    ]) {
      expect(() => compileMap(text), text).toThrow("not a version 3 source map");
    }
    expect(() => compileMap("not json")).toThrow();
    expect(() => compileMap('{"version":3,"sources":["a.ts"],"mappings":"AA!A"}')).toThrow(
      "bad mappings character at 2"
    );
  });
});

/** An upload seam over a list of map texts. */
function seam(files: Record<string, string | Error | string[]>) {
  const puts: { url: string; headers: Readonly<Record<string, string>>; size: number }[] = [];
  const printed: string[] = [];
  let status = 200;
  const io: UploadIo = {
    run: async () => ({ code: 1, stdout: "" }),
    read: async path => {
      const text = files[path];
      if (text instanceof Error) throw text;
      return String(text);
    },
    write: async () => {},
    print: line => {
      printed.push(line);
    },
    list: async () => Object.keys(files),
    put: async (url, body, headers) => {
      puts.push({ url, headers, size: body.byteLength });
      return { status };
    }
  };
  return {
    io,
    puts,
    printed,
    answer: (next: number) => {
      status = next;
    }
  };
}

const goodMap = JSON.stringify({ version: 3, sources: ["a.ts"], mappings: "AAAA" });

describe("uploadMaps", () => {
  const input = {
    endpoint: "https://analytics.test/",
    project: "mm 7",
    build: 31,
    platform: "android" as const,
    dir: "dist",
    buildKey: "bk"
  };

  // Catches an endpoint with a trailing slash that doubles it in the URL, a file name or project id
  // that is not escaped in the path, a Windows path whose directory leaks into the name, a map
  // path with no `.map` that loses characters, and a key that is printed.
  it("puts each map to the endpoint with the name of its minified file, and prints no key", async () => {
    const { io, puts, printed } = seam({
      "dist\\maps\\my game.js.map": goodMap,
      "dist/bundle.js": goodMap
    });
    const result = await uploadMaps(input, io);
    expect(result.ok).toBe(true);
    expect(puts.map(put => put.url)).toEqual([
      "https://analytics.test/v1/sourcemaps/mm%207/31/android/my%20game.js",
      "https://analytics.test/v1/sourcemaps/mm%207/31/android/bundle.js"
    ]);
    expect(puts[0]?.headers).toEqual({
      authorization: "Bearer bk",
      "content-type": "application/octet-stream",
      "content-length": String(puts[0]?.size)
    });
    expect(printed.join("\n")).not.toContain("bk");
    expect(printed[0]).toMatch(/^my game\.js\t\d+ bytes$/);
  });

  // Catches an upload that goes on past a map that does not compile (the build log shows a stored
  // count that hides it), a failure with no file name, and a non-Error throw that crashes.
  it("stops at a map that does not compile and names its file", async () => {
    const broken = seam({ "a.js.map": goodMap, "b.js.map": "not json", "c.js.map": goodMap });
    const result = await uploadMaps(input, broken.io);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/^b\.js: /) });
    expect(broken.puts).toHaveLength(1);
    const odd = seam({ "a.js.map": "x" });
    odd.io.read = async () => {
      throw "disk gone";
    };
    expect(await uploadMaps(input, odd.io)).toEqual({ ok: false, error: "a.js: unreadable" });
  });

  // Catches a refused upload counted as stored, and an empty folder reported as a failure.
  it("a status other than 200 fails with it, and no maps is zero files", async () => {
    const refused = seam({ "a.js.map": goodMap });
    refused.answer(401);
    expect(await uploadMaps(input, refused.io)).toEqual({
      ok: false,
      error: "a.js: the server answered 401"
    });
    expect(refused.printed).toEqual([]);
    expect(await uploadMaps(input, seam({}).io)).toEqual({
      ok: true,
      value: { files: 0, bytes: 0 }
    });
  });

  // Catches `uploadMaps` rejecting when the folder cannot be listed (the list call ran outside any
  // try), and nothing being said about which folder.
  it("returns a failure naming the folder when the list throws", async () => {
    const { io, puts } = seam({ "a.js.map": goodMap });
    io.list = async () => {
      throw new Error("ENOENT");
    };
    expect(await uploadMaps(input, io)).toEqual({ ok: false, error: "dist: ENOENT" });
    expect(puts).toEqual([]);
  });

  // Catches `uploadMaps` rejecting when the network fails on a PUT (the put call ran outside any
  // try), the later maps still being sent, and a failure with no file name.
  it("returns a failure naming the file when a put throws, and sends no more", async () => {
    const { io, puts, printed } = seam({ "a.js.map": goodMap, "b.js.map": goodMap });
    io.put = async () => {
      throw new Error("fetch failed");
    };
    expect(await uploadMaps(input, io)).toEqual({ ok: false, error: "a.js: fetch failed" });
    expect(puts).toEqual([]);
    expect(printed).toEqual([]);
  });
});

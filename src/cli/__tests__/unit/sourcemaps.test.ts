import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  blockRange,
  frameAt,
  type GeneratedPosition,
  parseHeader
} from "../../../plugins/server/sourcemaps/lookup";
import { compileMap } from "../../sourcemaps";

// Written by @jridgewell/gen-mapping; the expected answers below were read from
// @jridgewell/trace-mapping over the same file, so the compiler and the reader are checked against
// an encoder and a decoder that are not ours. Line 1 has 300 segments (block 0 ends at segment
// 255), line 2 has 40, line 3 one segment with no source.
const fixture = readFileSync(new URL("../fixtures/game.js.map", import.meta.url), "utf8");

/** The two reads of the server: the header with the index, then one block. */
function lookup(bytes: Uint8Array, at: GeneratedPosition) {
  const header = parseHeader(bytes.subarray(0, 32));
  const index = bytes.subarray(header.index.offset, header.index.offset + header.index.length);
  const range = blockRange(header, index, at);
  if (!range) return undefined;
  return frameAt(bytes.subarray(range.offset, range.offset + range.length), at);
}

describe("compileMap and lookup", () => {
  const bytes = compileMap(fixture);

  it("agree with an independent decoder on the first, a middle and the last mapping", () => {
    expect(lookup(bytes, { line: 1, column: 3 })).toEqual({
      file: "src/board.ts",
      line: 1,
      name: ""
    });
    expect(lookup(bytes, { line: 1, column: 1055 })).toEqual({
      file: "src/board.ts",
      line: 151,
      name: "flip"
    });
    expect(lookup(bytes, { line: 2, column: 196 })).toEqual({
      file: "src/board.ts",
      line: 340,
      name: "score"
    });
  });

  it("a frame at a block boundary reads the right block on both sides", () => {
    expect(parseHeader(bytes).blocks).toBe(2);
    expect(lookup(bytes, { line: 1, column: 1788 })).toEqual({
      file: "src/board.ts",
      line: 256,
      name: "flip"
    });
    expect(lookup(bytes, { line: 1, column: 1795 })).toEqual({
      file: "src/shop.ts",
      line: 257,
      name: ""
    });
    expect(lookup(bytes, { line: 1, column: 1799 })?.line).toBe(257);
  });

  it("before the first mapping, after the last of a line, and a segment with no source", () => {
    expect(lookup(bytes, { line: 1, column: 2 })).toBeUndefined();
    expect(lookup(bytes, { line: 1, column: 2596 })).toEqual({
      file: "src/flows/intro.ts",
      line: 300,
      name: "score"
    });
    expect(lookup(bytes, { line: 3, column: 0 })).toBeUndefined();
    expect(lookup(bytes, { line: 4, column: 0 })).toBeUndefined();
  });

  it("refuses a file that is not a version 3 map, and junk that is not a lookup file", () => {
    expect(() => compileMap('{"version":2,"sources":[],"mappings":""}')).toThrow("version 3");
    expect(() => compileMap('{"version":3,"sources":["a.ts"],"mappings":"A!"}')).toThrow();
    expect(() => parseHeader(new Uint8Array(32))).toThrow("not a lookup file");
  });
});

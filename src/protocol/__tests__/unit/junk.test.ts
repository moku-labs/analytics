import { describe, expect, it } from "vitest";
import * as protocol from "../../index";
import { defaultSwitches } from "../../validate";
import { packetOf, playerId, rawPacketOf, record, schema } from "./fixtures";

const cyclic: Record<string, unknown> = { packet: "p-1", name: "error.flow", t: 1 };
cyclic.self = cyclic;
cyclic.records = [cyclic];
cyclic.a = { trail: [cyclic], context: cyclic };

const hostile = new Proxy(
  {},
  {
    get() {
      throw new Error("get");
    },
    has() {
      throw new Error("has");
    },
    ownKeys() {
      throw new Error("ownKeys");
    },
    getOwnPropertyDescriptor() {
      throw new Error("getOwnPropertyDescriptor");
    },
    getPrototypeOf() {
      throw new Error("getPrototypeOf");
    }
  }
);

let deep: Record<string, unknown> = {};
for (let level = 0; level < 10_000; level += 1) deep = { a: deep, records: [deep] };

const huge = {
  ...rawPacketOf(),
  records: Array.from({ length: 100_000 }, (_, index) => ({ name: `x${index}` }))
};

const junk: unknown[] = [
  undefined,
  JSON.parse("null"),
  0,
  -1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "",
  "x".repeat(100_000),
  true,
  Symbol("junk"),
  10n,
  [],
  {},
  () => 1,
  new Uint8Array(3),
  cyclic,
  hostile,
  deep,
  huge,
  rawPacketOf([cyclic, hostile, deep, JSON.parse("null"), 7]),
  { ...rawPacketOf(), player: hostile },
  packetOf([record("error.exception", { context: {} })], { session: { id: "s", sample: 3 } }),
  // A stored schema that looks whole and is not: a field table of junk, a problem that throws.
  {
    version: "1-0-0",
    names: [],
    places: [],
    fields: { x: JSON.parse("null") },
    problems: [hostile]
  }
];

// One valid call per function export: each junk value replaces one argument at a time.
const validArguments: Record<string, unknown[]> = {
  base64url: [new Uint8Array([1, 2])],
  bucketOf: [3200, 2],
  checkPacket: [packetOf([]), schema, defaultSwitches],
  defineSchema: [{ version: "1-0-0" }],
  edgeOf: [3, 2],
  factsOf: [packetOf([]), schema],
  fieldsOf: [schema],
  fromBase64url: ["aGk"],
  hmacSha256: [new Uint8Array([1]), new Uint8Array([2])],
  isCommit: ["a1b2c3d"],
  isCrash: ["crashed"],
  isPacket: [packetOf([])],
  isStateText: ["L12 X15"],
  keptAt: [playerId, 2],
  sameSignature: ["abc", "abc"],
  schemaData: [schema],
  schemaFrom: [{ version: "1-0-0" }],
  schemaProblems: [schema],
  sha256: [new Uint8Array([1])],
  sign: ["key", "body"],
  utf8: ["text"]
};

const exported: Record<string, unknown> = { ...protocol };
const functions = Object.entries(exported).filter(
  (entry): entry is [string, (...values: unknown[]) => unknown] => typeof entry[1] === "function"
);

describe("no export throws on junk input", () => {
  // Catches a guard missing in front of any export: hard rule 1, a failure never reaches the game.
  it("has a valid call for every function export", () => {
    expect(functions.map(([name]) => name).toSorted()).toEqual(
      Object.keys(validArguments).toSorted()
    );
  });

  it.each(functions)("%s", (name, fn) => {
    const valid = validArguments[name] ?? [];
    for (const value of junk) {
      for (let position = 0; position < Math.max(valid.length, 1); position += 1) {
        const values = valid.with(position, value);
        expect(() => fn(...values), `${name} argument ${position}`).not.toThrow();
      }
      expect(() => fn(value, value, value), name).not.toThrow();
    }
  });

  // Catches a junk body that is answered as anything but a refusal.
  it("checkPacket refuses every junk body", () => {
    for (const value of junk.slice(0, junk.indexOf(huge))) {
      expect(protocol.checkPacket(value, schema, defaultSwitches)).toEqual({
        verdict: "refuse",
        reason: "not-a-packet"
      });
    }
  });
});

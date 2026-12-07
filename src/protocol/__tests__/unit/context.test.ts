/* oxlint-disable unicorn/no-null -- a number that is not finite becomes `null`, and a context that is `null` is refused: both are values under test */
import { describe, expect, it } from "vitest";
import type { ContextInput, ErrorContext, TrimOptions } from "../../context";
import { checkContext, trimContext, utf8Length } from "../../context";
import { limits } from "../../limits";
import { utf8 } from "../../sign";
import { playerId } from "./fixtures";

const options: TrimOptions = { ...limits.context, player: playerId, exclude: [] };

const trim = (input: ContextInput, patch: Partial<TrimOptions> = {}): ErrorContext =>
  trimContext(input, { ...options, ...patch });

const bytesOf = (value: unknown): number => utf8(JSON.stringify(value)).length;

/** A value at a path of nested objects. */
const at = (value: unknown, path: readonly string[]): unknown => {
  let inner = value;
  for (const key of path) inner = (inner as Record<string, unknown>)[key];
  return inner;
};

/**
 * A copy of a value that counts every property read, at any depth: the cost of a walk.
 *
 * @param value - The value.
 * @returns The counted value and the counter.
 */
function counted<T extends object>(value: T): { value: T; reads: { count: number } } {
  const reads = { count: 0 };
  const wrapped = new WeakMap<object, object>();
  const wrap = (inner: object): object => {
    const known = wrapped.get(inner);
    if (known !== undefined) return known;
    const proxy = new Proxy(inner, {
      get(target, key, receiver) {
        if (typeof key === "string" && key !== "length") reads.count += 1;
        const read: unknown = Reflect.get(target, key, receiver);
        return typeof read === "object" && read !== null ? wrap(read) : read;
      }
    });
    wrapped.set(inner, proxy);
    return proxy;
  };
  return { value: wrap(value) as T, reads };
}

describe("utf8Length", () => {
  // Catches a byte count that differs from what is sent: the queue cap and the packet cap would
  // let through more than their bytes, or cut too early.
  it("counts the bytes utf8 writes, for ASCII, Cyrillic, emoji and a lone surrogate", () => {
    for (const text of ["", "board/merge", "Привет", "👋 ok 🎉", "a\uD83Db", "\uDC00", "é€😀"]) {
      expect(utf8Length(text)).toBe(utf8(text).length);
    }
    expect(utf8Length(42 as unknown as string)).toBe(0);
  });
});

describe("trimContext: the walk", () => {
  // Catches a long string or key sent whole, and a cut that splits an emoji into a broken pair.
  it("cuts a string and a key over 200 characters to 199 and …, never inside a pair", () => {
    const long = "x".repeat(300);
    const context = trim({ player: { note: long, [long]: 1, emoji: `${"a".repeat(198)}😀tail` } });
    const player = context.player as Record<string, unknown>;
    expect(player.note).toBe(`${"x".repeat(199)}…`);
    expect(player[`${"x".repeat(199)}…`]).toBe(1);
    expect(player.emoji).toBe(`${"a".repeat(198)}…`);
  });

  // Catches a deep save walked to its bottom: the depth bound is what keeps one branch from
  // spending the whole budget.
  it("replaces an object past 10 levels by a marker counting its entries", () => {
    let deep: Record<string, unknown> = { a: 1, b: 2 };
    for (let level = 0; level < 12; level += 1) deep = { n: deep };
    const player = trim({ player: deep }).player;
    const path = Array.from({ length: 9 }, () => "n");
    expect(at(player, path)).toEqual({ n: { "…": 1 } });
  });

  // Catches a node budget that is not shared across the parts, a cut end with no marker, and a
  // later part sent whole after the budget ran out.
  it("stops at 4000 values across the parts, with a marker counting what was cut", () => {
    const list = Array.from({ length: 5000 }, () => 0);
    const context = trim({ flow: { path: "board" }, player: { list }, session: { turn: 3 } });
    const kept = (context.player as { list: unknown[] }).list;
    // flow (2 values), player and list (2): 3996 numbers are kept, 1004 are counted.
    expect(kept).toHaveLength(3997);
    expect(kept.at(-1)).toEqual({ "…": 1004 });
    expect(kept.at(-2)).toBe(0);
    expect(context.session).toEqual({ "…": 1 });
    expect(trim({ player: { list } }, { nodes: 10 }).player).toEqual({
      list: [...list.slice(0, 8), { "…": 4992 }]
    });
  });

  // Catches a second trim that changes the first: the server and the pack ladder trim contexts
  // that were trimmed already, and a count would grow or a marker turn into data.
  it("gives the same context when it trims its own output", () => {
    const list = Array.from({ length: 5000 }, (_, index) => ({ id: index, tag: "t".repeat(40) }));
    let deep: Record<string, unknown> = { leaf: true };
    for (let level = 0; level < 14; level += 1) deep = { n: deep, m: [1, 2] };
    const inputs: ContextInput[] = [
      { player: { list, wallet: { crystals: 75 } }, session: { turn: 1 }, missing: ["screen"] },
      { player: deep, logs: ["l".repeat(500)] },
      { flow: { stack: Array.from({ length: 30 }, () => ({ flow: "f", node: "n".repeat(90) })) } },
      { player: { list: Array.from({ length: 5000 }, () => 1), extra: { a: 1 } } }
    ];
    for (const input of inputs) {
      for (const patch of [{}, { nodes: 50 }, { bytes: 3000 }]) {
        const once = trim(input, patch);
        expect(trim(once, patch)).toEqual(once);
      }
    }
  });

  // The privacy rule: catches a never-sent field matched only by its exact name, so that a
  // purchase token under any other spelling reaches the server.
  it("leaves out every key containing a never-sent name, in any case", () => {
    const player = {
      purchaseToken: "t",
      Purchases: [1],
      TransactionId: "GPA.1",
      EMAIL: "a@b.c",
      tokens: 5,
      myPassword: "p",
      lastReceipt: {},
      proofOfPlay: 1,
      playerIdHash: "h",
      gold: 7
    };
    expect(trim({ player, session: { inner: { token: "x", kept: 1 } } })).toEqual({
      player: { gold: 7 },
      session: { inner: { kept: 1 } }
    });
  });

  // The privacy rule: catches the player id sent inside a context, which would link an error to
  // a player.
  it("leaves out every string and key containing the player id", () => {
    const player = { friend: `id:${playerId}`, [`k${playerId}`]: 1, list: ["a", playerId, "b"] };
    expect(trim({ player, logs: [{ event: `x ${playerId}` }] })).toEqual({
      player: { list: ["a", "b"] },
      logs: [{}]
    });
  });

  // Catches an exclude path that stops at an array, so a field inside every journal entry or
  // every list element is sent anyway, and a whole-part exclude that is ignored.
  it("applies an exclude path through arrays and drops a whole part", () => {
    const inputs = [
      { path: "home", payload: { code: "A1", size: 2 } },
      { path: "shop", payload: [{ code: "B2", size: 3 }] }
    ];
    const context = trim(
      { inputs, session: { sheet: { a: 1 }, turn: 2 }, logs: [{ event: "e" }] },
      { exclude: [["inputs", "payload", "code"], ["session", "sheet"], ["logs"]] }
    );
    expect(context).toEqual({
      inputs: [
        { path: "home", payload: { size: 2 } },
        { path: "shop", payload: [{ size: 3 }] }
      ],
      session: { turn: 2 }
    });
  });

  // Catches a walk that reads a big save whole before it cuts: a 5 MB save on a phone would cost
  // its time and memory at the moment of an error.
  it("reads a 5 MB save within the node bound and sends at most 24000 bytes", () => {
    const album = Array.from({ length: 50_000 }, (_, index) => ({
      id: index,
      name: "card".repeat(20),
      rarity: "common"
    }));
    const save = { wallet: { crystals: 75 }, album, history: [{ at: 1 }] };
    expect(bytesOf(save)).toBeGreaterThan(5_000_000);
    const { value, reads } = counted(save);
    const context = trim({ player: value, missing: ["screen"] });
    expect(reads.count).toBeLessThanOrEqual(limits.context.nodes + limits.context.depth + 2);
    expect(bytesOf(context)).toBeLessThanOrEqual(limits.context.bytes);
    expect(context.cut).toEqual(["player.album"]);
    expect(context.missing).toEqual(["screen"]);
    expect(at(context.player, ["wallet", "crystals"])).toBe(75);
  });

  // Catches a deep flow stack that spends the context's bytes before the save gets any.
  it("brings flow under 2000 bytes: inputs to markers from the outermost, then the top 5 frames", () => {
    const stack = Array.from({ length: 8 }, (_, index) => ({
      flow: "f",
      node: `n${index}`,
      input: { a: "x".repeat(190), b: "y".repeat(190) }
    }));
    const flow = trim({ flow: { path: "f/n7", mode: "live", stack, waiting: {} } }).flow;
    const frames = (flow as { stack: { input: unknown }[] }).stack;
    expect(bytesOf(flow)).toBeLessThanOrEqual(limits.context.flowBytes);
    expect(frames[0]?.input).toEqual({ "…": 2 });
    expect(frames[7]?.input).toEqual(stack[7]?.input);

    const many = Array.from({ length: 40 }, (_, index) => ({
      flow: "f",
      node: `node${index}`.padEnd(60, "x")
    }));
    const cut = trim({ flow: { path: "f", mode: "live", stack: many, waiting: {} } }).flow;
    expect((cut as { stack: unknown[] }).stack).toEqual([{ "…": 35 }, ...many.slice(-5)]);
  });

  // Catches a context that cannot fit sent over its bytes anyway.
  it("gives { cut: [removed] } when nothing fits", () => {
    expect(trim({ player: { a: 1 } }, { bytes: 0 })).toEqual({ cut: ["removed"] });
  });

  // Catches values JSON would drop or break counted and kept: an undefined field, a function and
  // a number that is not finite.
  it("drops undefined and functions, and keeps a non-finite number as null", () => {
    const player = { a: undefined, f: () => 1, n: Number.NaN, i: Number.POSITIVE_INFINITY, ok: 1 };
    expect(trim({ player, session: undefined })).toEqual({ player: { n: null, i: null, ok: 1 } });
  });
});

describe("checkContext", () => {
  // Catches a server that stores whatever a phone sends in place of a context.
  it("drops a value that is not a plain object", () => {
    for (const value of [null, "context", 3, [{ player: {} }]]) {
      expect(checkContext(value, playerId)).toBeUndefined();
    }
  });

  // The privacy rule on the server: catches an old or forged build that sends a never-sent key or
  // the player id inside a context.
  it("removes never-sent keys and the player id, keeps the parts, missing and cut", () => {
    const value = {
      player: { playerId, gold: 1, nested: [`x${playerId}`, "y"], Purchase: {} },
      missing: ["screen", 3],
      cut: ["player.album"],
      other: { a: 1 }
    };
    expect(checkContext(value, playerId)).toEqual({
      player: { gold: 1, nested: ["y"] },
      missing: ["screen"],
      cut: ["player.album"]
    });
  });

  // The privacy rule on the server: catches a key that is the player id, which would link the
  // error to a player as surely as a string value does.
  it("removes a key that contains the player id", () => {
    const value = { player: { [`by-${playerId}`]: 1, gold: 2 }, session: { [playerId]: { a: 1 } } };
    expect(checkContext(value, playerId)).toEqual({ player: { gold: 2 }, session: {} });
  });

  // Catches a context so large that the server's copy costs a request's time and memory.
  it("drops a context over 10000 values or over 40000 bytes", () => {
    const wide = { player: { list: Array.from({ length: limits.context.maxNodes }, () => 0) } };
    expect(checkContext(wide, playerId)).toBeUndefined();
    const heavy = { player: { list: Array.from({ length: 300 }, () => "z".repeat(150)) } };
    expect(checkContext(heavy, playerId)).toBeUndefined();
    const fits = { player: { list: Array.from({ length: 100 }, () => "z".repeat(150)) } };
    expect(checkContext(fits, playerId)).toEqual(fits);
  });

  // Catches a getter that throws reaching the request: checkContext never throws.
  it("never throws on a value whose read throws", () => {
    const value = {
      get player(): never {
        throw new Error("boom");
      }
    };
    expect(checkContext(value, playerId)).toBeUndefined();
  });
});

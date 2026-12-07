/* oxlint-disable unicorn/no-null -- a number that is not finite becomes `null`, and a context that is `null` is refused: both are values under test */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextInput, ErrorContext, TrimOptions } from "../../context";
import { checkContext, holdsPlayer, trimContext, utf8Length, withoutPlayer } from "../../context";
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

/** A value parsed from JSON text, as a request body is: a `__proto__` key in it is an own key. */
const parsed = (json: string): Record<string, unknown> =>
  JSON.parse(json) as Record<string, unknown>;

afterEach(() => {
  vi.restoreAllMocks();
});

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

  // Catches a marker met in reach opened as an object: it would spend a node of the budget on its
  // `"…"` key, so a second trim would cut what the first kept.
  it("keeps a marker met again as one value, spending one node", () => {
    const input = { player: { a: { "…": 7 }, b: 1 } };
    expect(trim(input, { nodes: 3 }).player).toEqual({ a: { "…": 7 }, b: 1 });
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

  // Catches the keys of a wide object listed again for every reference to it: with one dictionary
  // shared by every too-deep entry, the work was entries x width (a 4 000 item list of a 50 000 key
  // dictionary at depth 10 of a flow payload) instead of one listing.
  it("lists the keys of a wide object once, however many too-deep entries point at it", () => {
    const dictionary = Object.fromEntries(
      Array.from({ length: 2000 }, (_, index) => [`k${index}`, index])
    );
    const listed = { count: 0 };
    const shared = new Proxy(dictionary, {
      ownKeys(target) {
        listed.count += 1;
        return Reflect.ownKeys(target);
      }
    });
    let nest: unknown = Array.from({ length: 1000 }, () => shared);
    for (let level = 0; level < 9; level += 1) nest = { n: nest };
    // Every entry past the depth bound is a marker with the width, from one listing.
    const part = at(
      trim({ player: nest }).player,
      Array.from({ length: 9 }, () => "n")
    );
    expect(part).toEqual(Array.from({ length: 1000 }, () => ({ "…": 2000 })));
    expect(listed.count).toBeLessThanOrEqual(1);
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

  // Catches an own key `__proto__` of a request body that sets the prototype of the copy: the
  // copy measures 2 bytes and its prototype holds a 47 000 character part that passes the byte
  // bound and is stored.
  it("drops a context whose own __proto__ key hides a part over the byte bound", () => {
    const hidden = parsed(`{"__proto__":{"player":"${"x".repeat(47_000)}"}}`);
    expect(Object.keys(hidden)).toEqual(["__proto__"]);
    expect(checkContext(hidden, playerId)).toBeUndefined();
    // A small one is no part: nothing is read through the prototype of the copy.
    expect(checkContext(parsed('{"__proto__":{"player":{"gold":1}}}'), playerId)).toEqual({});
  });

  // Catches a nested own `__proto__` key that changes the prototype of a stored object: every
  // lookup on it then finds fields nobody sent.
  it("keeps a nested __proto__ key as data and leaves the prototype of the copy alone", () => {
    const kept = checkContext(parsed('{"player":{"__proto__":{"admin":true},"gold":1}}'), playerId);
    const player = kept?.player as Record<string, unknown>;
    expect(Object.getPrototypeOf(player)).toBe(Object.prototype);
    expect("admin" in player).toBe(false);
    expect(JSON.stringify(player)).toBe('{"__proto__":{"admin":true},"gold":1}');
  });
});

describe("holdsPlayer", () => {
  // Catches an empty id held by every text (`includes("")` is true): with no id yet, no screen or
  // text would ever be sent.
  it("holds the id where it occurs, and an empty id is held by no text", () => {
    expect(holdsPlayer(`board/${playerId}`, playerId)).toBe(true);
    expect(holdsPlayer("board", playerId)).toBe(false);
    expect(holdsPlayer("board", "")).toBe(false);
  });
});

describe("withoutPlayer", () => {
  // The privacy rule: catches an id left in a text after the first one, and an empty id that would
  // put a marker between every character.
  it("replaces every occurrence of the id by …, and an empty id replaces nothing", () => {
    expect(withoutPlayer(`a ${playerId} b ${playerId}`, playerId)).toBe("a … b …");
    expect(withoutPlayer("no id here", playerId)).toBe("no id here");
    expect(withoutPlayer("abc", "")).toBe("abc");
  });
});

describe("trimContext: a key named __proto__", () => {
  // Catches an own `__proto__` key of a save (parsed from JSON) that sets the prototype of the
  // trimmed copy: the key vanishes from the context and the object inherits what it held.
  it("keeps it as data, in the walk and in the byte cut, and changes no prototype", () => {
    const kept = trim({ player: parsed('{"__proto__":{"admin":true},"gold":1}') }).player as Record<
      string,
      unknown
    >;
    expect(Object.getPrototypeOf(kept)).toBe(Object.prototype);
    expect("admin" in kept).toBe(false);
    expect(Object.getOwnPropertyDescriptor(kept, "__proto__")?.value).toEqual({ admin: true });

    const big = parsed(
      `{"__proto__":{"a":"${"x".repeat(150)}","b":"${"y".repeat(150)}"},"gold":1}`
    );
    const cut = trim({ player: big }, { bytes: 200 });
    const player = cut.player as Record<string, unknown>;
    expect(cut.cut).toEqual(["player.__proto__"]);
    expect(Object.getPrototypeOf(player)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(player, "__proto__")?.value).toEqual({ "…": 2 });
    expect(player.gold).toBe(1);
  });
});

describe("trimContext: the work is bounded by nodes", () => {
  // Catches a walk that spends nothing on a removed entry: a 5 000 000 entry array of holes (each
  // read as undefined and dropped) is read to its end at the moment of an error.
  it("reads a sparse array of 5 000 000 holes in a flow payload within the node bound", () => {
    const holes: unknown[] = [];
    holes.length = 5_000_000;
    const { value, reads } = counted(holes);
    const flow = { path: "p", mode: "live", stack: [{ flow: "f", node: "n", input: value }] };
    const context = trim({ flow });
    expect(reads.count).toBeLessThanOrEqual(limits.context.nodes + limits.context.depth + 2);
    const input = at(context.flow, ["stack"]) as { input: unknown[] }[];
    expect(input[0]?.input).toEqual([{ "…": expect.any(Number) }]);
    expect((input[0]?.input[0] as { "…": number })["…"]).toBeGreaterThan(4_990_000);
  });

  // Catches a typed array walked as an object: `Object.keys` of a 1 000 000 byte array makes a
  // million strings, and a Map, a Set, a Date or a buffer is sent as `{}`, silently emptied.
  it("turns a typed array, a buffer, a Map, a Set and a Date into a marker before any key is read", () => {
    const keys = vi.spyOn(Object, "keys");
    const blob = new Uint8Array(1_000_000);
    const flow = { path: "p", mode: "live", stack: [{ flow: "f", node: "n", input: blob }] };
    const context = trim({
      flow,
      player: {
        buffer: new ArrayBuffer(8),
        map: new Map([[1, 2]]),
        set: new Set([1]),
        date: new Date(0)
      }
    });
    const widest = Math.max(
      ...keys.mock.results.map(result => (result.type === "return" ? result.value.length : 0))
    );
    expect(widest).toBeLessThan(100);
    expect(at(context.flow, ["stack"])).toEqual([{ flow: "f", node: "n", input: { "…": 1 } }]);
    expect(context.player).toEqual({
      buffer: { "…": 1 },
      map: { "…": 1 },
      set: { "…": 1 },
      date: { "…": 1 }
    });
  });

  // Catches keys that cost nothing: 10 000 never-sent keys are skipped without a count, so the
  // walk is bounded by neither the budget nor the keys it keeps; and a rest that is counted key
  // by key after the budget ran out. The calls of `toLowerCase`, one per key looked at, count it.
  it("counts skipped keys against the budget and looks at no key after it ran out", () => {
    const secrets = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`token${i}`, i]));
    const lower = vi.spyOn(String.prototype, "toLowerCase");
    const context = trim({ player: { ...secrets, gold: 1 } }, { nodes: 100 });
    // The part, then 99 skipped keys; the 100th entry finds no budget: 10 001 keys, 99 gone.
    expect(context.player).toEqual({ "…": 10_001 - 99 });
    expect(lower.mock.calls.length).toBeLessThanOrEqual(100 + 2);

    lower.mockClear();
    const wide = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, i]));
    const part = trim({ player: wide }, { nodes: 100 }).player as Record<string, unknown>;
    // The part and 98 keys are read; the 100th entry finds no budget: 99 keys kept, the rest counted.
    expect(Object.keys(part)).toHaveLength(100);
    expect(part["…"]).toBe(20_000 - 99);
    expect(lower.mock.calls.length).toBeLessThanOrEqual(100 + 2);
  });
});

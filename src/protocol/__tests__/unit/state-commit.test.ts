import { describe, expect, it } from "vitest";
import { isStateText } from "../../families";
import { isCommit } from "../../read";
import type { CheckResult, FieldValue, Switches } from "../../types";
import { checkPacket, defaultSwitches } from "../../validate";
import { packetOf, playerId, rawPacketOf, record, schema } from "./fixtures";

/** The three switches at `quarantine`: what would quarantine a wrong type or an unknown field. */
const strict: Switches = {
  unknownName: "quarantine",
  unknownField: "quarantine",
  wrongType: "quarantine"
};

/** `null`, which a phone can send and which the lint rules keep out of literals. */
const nothing: unknown = JSON.parse("null");

const okOf = (result: CheckResult) => {
  if (result.verdict !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
};

const start = (a: Record<string, FieldValue> = {}) =>
  record("session.start", { clock: "server", ...a });
const end = (a: Record<string, FieldValue> = {}) => record("session.end", { status: "ok", ...a });

/** A packet with one record whose `a` is junk typed loosely, as a hostile phone could send. */
const sentWith = (name: string, a: Record<string, unknown>, from: Record<string, unknown> = {}) => {
  const raw = rawPacketOf([{ name, t: 10, sev: "info", by: "app", a }]);
  Object.assign(raw.from as Record<string, unknown>, from);
  return raw;
};

describe("isStateText", () => {
  // Catches a limit off by one: 160 characters are the most, 161 are too many, the empty text says
  // nothing.
  it("160 characters pass, 161 do not, one passes, the empty text does not", () => {
    expect(isStateText("a".repeat(160))).toBe(true);
    expect(isStateText("a".repeat(161))).toBe(false);
    expect(isStateText("a")).toBe(true);
    expect(isStateText("")).toBe(false);
  });

  // Catches an alphabet that grows (`_`, a quote, a brace, a line break, a non-ASCII letter) and a
  // value that is not a string passing because `RegExp.test` turns it into text.
  it("letters, digits, space, colon, dot, comma, slash and hyphen pass; anything else and anything that is not a string does not", () => {
    expect(isStateText("L12 X15 E05:4/tea T:done P:s1v Q:order la:3e,rh:6,tr:4")).toBe(true);
    for (const allowed of "aZ09 :.,/-") expect(isStateText(`L${allowed}X`), allowed).toBe(true);
    for (const bad of ["_", '"', "{", "+", ";", "\n", "\t", "é", "я"]) {
      expect(isStateText(`L12${bad}X`), JSON.stringify(bad)).toBe(false);
    }
    for (const value of [12, nothing, undefined, {}, ["L12"]]) {
      expect(isStateText(value), String(value)).toBe(false);
    }
  });
});

describe("isCommit", () => {
  // Catches a hash of the wrong length, of the wrong case or alphabet, a lax suffix, a stray
  // character around it, and a number of seven digits passing through `RegExp.test`.
  it("7 lowercase hex characters, alone or followed by -dirty, and nothing else", () => {
    for (const good of ["a1b2c3d", "0000000", "a1b2c3d-dirty"]) {
      expect(isCommit(good), good).toBe(true);
    }
    const bad = [
      "a1b2c3",
      "a1b2c3d4",
      "A1B2C3D",
      "a1b2c3g",
      "a1b2c3d-Dirty",
      "a1b2c3d-dirty2",
      "a1b2c3d-",
      "-dirty",
      "a1b2c3d\n",
      " a1b2c3d",
      "",
      1_234_567,
      nothing,
      undefined
    ];
    for (const value of bad) expect(isCommit(value), String(JSON.stringify(value))).toBe(false);
  });
});

describe("checkPacket: state of session.start and session.end", () => {
  // Catches a valid state refused, cut, quarantined or counted as dropped, on the start, the own
  // end and the late end.
  it("keeps a valid state on session.start and on session.end as sent and counts nothing", () => {
    const longest = "a".repeat(160);
    const records = [
      start({ state: longest }),
      end({ state: "L12 X15 E05:4/tea" }),
      end({ session: "s-old", state: "L7 X3" })
    ];
    for (const switches of [defaultSwitches, strict]) {
      const result = okOf(checkPacket(packetOf(records), schema, switches));
      expect(result.packet.records.map(({ a }) => a.state)).toEqual([
        longest,
        "L12 X15 E05:4/tea",
        "L7 X3"
      ]);
      expect(result.packet.records[2]?.a.session).toBe("s-old");
      expect(result.droppedFields).toBe(0);
    }
  });

  // Catches a state of 161 characters cut to 160 (it would decode to something the game never said)
  // or quarantining the packet that carries the session's errors.
  it("drops a state of 161 characters: the field is gone, not cut, one dropped field is counted, the packet is ok whatever the switches", () => {
    const records = [start({ firstScreenMs: 2100, state: "a".repeat(161) })];
    for (const switches of [defaultSwitches, strict]) {
      const result = okOf(checkPacket(packetOf(records), schema, switches));
      expect(result.packet.records[0]?.a).toEqual({ firstScreenMs: 2100, clock: "server" });
      expect(result.droppedFields).toBe(1);
    }
  });

  // Catches a bad alphabet, an empty text or a non-string going to the wrongType switch, which
  // quarantines the whole packet.
  it.each([
    ["an underscore", "L12_X"],
    ["braces", "L12 {x}"],
    ["non-ASCII letters", "уровень 3"],
    ["the empty text", ""],
    ["a number", 12],
    ["null", nothing],
    ["a boolean", true]
  ])("drops a state with %s, whatever the switches", (_label, state) => {
    for (const switches of [defaultSwitches, strict]) {
      const sent = sentWith("session.start", { clock: "server", state });
      const result = okOf(checkPacket(sent, schema, switches));
      expect(result.packet.records[0]?.a).toEqual({ clock: "server" });
      expect(result.droppedFields).toBe(1);
    }
  });

  // Catches the player id reaching storage inside a state of the allowed alphabet (this id has no
  // `_`, so the alphabet alone lets it through).
  it("drops a state that holds the packet's player id", () => {
    const records = [end({ state: `L12 ${playerId}` })];
    const result = okOf(checkPacket(packetOf(records), schema, strict));
    expect(result.packet.records[0]?.a).toEqual({ status: "ok" });
    expect(result.droppedFields).toBe(1);
    const stored = JSON.stringify({ ...result.packet, player: undefined });
    expect(stored).not.toContain(playerId);
  });

  // Catches a state that is taken on a record that does not list it: it is an unknown field there.
  it("a state on a record that is not session.start or session.end is an unknown field", () => {
    for (const name of ["session.background", "progress.start"]) {
      const records = [record(name, { state: "L12 X15" })];
      const dropped = okOf(checkPacket(packetOf(records), schema, defaultSwitches));
      expect(dropped.packet.records[0]?.a, name).not.toHaveProperty("state");
      expect(dropped.droppedFields, name).toBe(1);
      expect(checkPacket(packetOf(records), schema, strict), name).toEqual({
        verdict: "quarantine",
        reason: "unknown-field",
        detail: `${name}.state`
      });
    }
  });

  // Catches an older server (its field table has no state) quarantining or storing the text of a
  // new game: the deploy order of the spec depends on this.
  it("a field table that does not know state drops it and counts it by default, and quarantines it under the quarantine switch", () => {
    const old = {
      ...schema,
      fields: {
        ...schema.fields,
        "session.start": { firstScreenMs: "number", clock: ["server", "counter", "device"] },
        "session.end": {
          status: ["ok", "exited", "unhandled", "crashed", "abnormal"],
          screen: "identifier",
          session: "identifier",
          seconds: "number"
        }
      }
    } as const;
    const records = [start({ state: "L12 X15" }), end({ state: "L13 X2" })];
    const result = okOf(checkPacket(packetOf(records), old, defaultSwitches));
    expect(result.packet.records.map(({ a }) => "state" in a)).toEqual([false, false]);
    expect(result.droppedFields).toBe(2);
    expect(checkPacket(packetOf(records), old, strict)).toEqual({
      verdict: "quarantine",
      reason: "unknown-field",
      detail: "session.start.state"
    });
  });
});

describe("checkPacket: from.commit", () => {
  // Catches the clean packet losing the commit (cleanPacket copies named keys only).
  it("keeps a from.commit of 7 hex and of 7 hex and -dirty in the clean packet", () => {
    for (const commit of ["a1b2c3d", "a1b2c3d-dirty"]) {
      const result = okOf(
        checkPacket(sentWith("session.background", {}, { commit }), schema, strict)
      );
      expect(result.packet.from.commit).toBe(commit);
      expect(result.droppedFields).toBe(0);
    }
  });

  // Catches a hostile or broken commit stored unchecked, and the packet being quarantined or
  // counted for it.
  it.each([
    ["a1b2c3"],
    ["A1B2C3D"],
    ["a1b2c3d4"],
    [1_234_567],
    ["x".repeat(300)],
    [nothing]
  ])("leaves out a from.commit of %j and keeps the packet", commit => {
    const sent = sentWith("session.start", { clock: "server" }, { commit });
    const result = okOf(checkPacket(sent, schema, strict));
    expect("commit" in result.packet.from).toBe(false);
    expect(result.droppedFields).toBe(0);
    expect(result.packet.records[0]?.a).toEqual({ clock: "server" });
  });

  // Catches the new server changing what an old game (no state, no commit) sends.
  it("a packet with no commit and no state is what it was", () => {
    const records = [start({ firstScreenMs: 900 }), end({ seconds: 42 })];
    const result = okOf(checkPacket(packetOf(records), schema, strict));
    expect("commit" in result.packet.from).toBe(false);
    expect(result.packet.records.map(({ a }) => a)).toEqual([
      { clock: "server", firstScreenMs: 900 },
      { status: "ok", seconds: 42 }
    ]);
    expect(result.droppedFields).toBe(0);
  });
});

import { describe, expect, expectTypeOf, it } from "vitest";
import { factsOf } from "../../facts";
import { limits } from "../../limits";
import { lossesOf, lossReasons } from "../../losses";
import type { CheckResult, Fact, LossCounts, LossReason, Packet } from "../../types";
import { checkPacket, defaultSwitches } from "../../validate";
import { rawPacketOf, schema } from "./fixtures";

/** A field holding the ten reasons in reverse order, `reason i` with the count `i + 1`. */
const reversedTen = (): Record<string, number> =>
  Object.fromEntries(
    lossReasons.toReversed().map(reason => [reason, lossReasons.indexOf(reason) + 1])
  );

/** The `dropped.reason` facts of a list. */
const reasonFacts = (facts: readonly Fact[]): Fact[] =>
  facts.filter(([metric]) => metric === "dropped.reason");

/** `count` names that are not reasons, each with a count of 1. */
const strangers = (count: number): Record<string, number> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`x.${index}`, 1]));

const okOf = (result: CheckResult) => {
  if (result.verdict !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
};

describe("lossesOf: the reasons and their order", () => {
  // Catches a stored body or a cell order that depends on the order of the phone's keys.
  it("lossesOf keeps the ten reasons and orders them as the contract does", () => {
    const result = lossesOf(reversedTen());
    expect(Object.keys(result ?? {})).toEqual([...lossReasons]);
    expect(Object.values(result ?? {})).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(lossesOf(result)).toEqual(result);
    expect(Object.keys(lossesOf(result) ?? {})).toEqual([...lossReasons]);
  });

  // Catches free text from a packet becoming a metric key or stored text, and a name such as
  // `constructor` or `__proto__` matching a member of the prototype instead of folding into other.
  it("a name outside the list is counted under other and never kept", () => {
    const result = lossesOf({
      "records.buffer": 3,
      "records.shiny": 2,
      other: 4,
      constructor: 1
    });
    expect(result).toEqual({ "records.buffer": 3, other: 7 });
    expect(JSON.stringify(result)).not.toMatch(/shiny|constructor/);

    const parsed: unknown = JSON.parse('{"__proto__": 5, "toString": 1, "records.off": 2}');
    const folded = lossesOf(parsed);
    expect(folded).toEqual({ "records.off": 2, other: 6 });
    expect(Object.keys(folded ?? {})).toEqual(["records.off", "other"]);
  });

  // Catches a name added to the type and not to the list (it would be counted as `other`), and a
  // list that someone can change at runtime.
  it("the list is the ten names of the type, in the contract's order, and frozen", () => {
    expectTypeOf<(typeof lossReasons)[number]>().toEqualTypeOf<LossReason>();
    expectTypeOf<Packet["droppedBy"]>().toEqualTypeOf<LossCounts | undefined>();
    expect([...lossReasons]).toEqual([
      "records.buffer",
      "records.off",
      "records.unknown",
      "fields.removed",
      "errors.limit",
      "records.fit",
      "packets.queue",
      "packets.refused",
      "failures.storage",
      "failures.guard"
    ]);
    expect(Object.isFrozen(lossReasons)).toBe(true);
  });
});

describe("lossesOf: the caps", () => {
  // Catches an off-by-one at the key cap, and a hostile field of thousands of keys walked and stored.
  it("32 keys are read and 33 are refused", () => {
    const unknowns = limits.lossKeys - lossReasons.length;
    const allowed = {
      ...Object.fromEntries(lossReasons.map(reason => [reason, 1])),
      ...strangers(unknowns)
    };
    expect(Object.keys(allowed)).toHaveLength(limits.lossKeys);
    const kept = lossesOf(allowed);
    expect(Object.keys(kept ?? {})).toHaveLength(lossReasons.length + 1);
    expect(kept?.other).toBe(unknowns);

    expect(lossesOf({ ...allowed, "x.last": 1 })).toBeUndefined();
  });

  // Catches 0 or a fraction counted, a huge number poisoning a sum, half a bad field trusted, and
  // a real game's large count thrown away together with its whole split.
  it("a count is a whole number from 1, cut down to the cap", () => {
    for (const count of [1, limits.lossCount]) {
      expect(lossesOf({ "records.buffer": count, "records.off": 2 }), String(count)).toEqual({
        "records.buffer": count,
        "records.off": 2
      });
    }
    for (const count of [limits.lossCount + 1, 2 ** 53, 1e300]) {
      expect(lossesOf({ "records.buffer": count, "records.off": 2 }), String(count)).toEqual({
        "records.buffer": limits.lossCount,
        "records.off": 2
      });
    }
    for (const count of [0, -1, 1.5, "3", Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        lossesOf({ "records.buffer": count, "records.off": 2 }),
        String(count)
      ).toBeUndefined();
    }
  });

  // Catches `other` summed past the cap and cut again on the second pass, so that the cells say
  // one number and the stored body another; and a sum of clamped counts that is itself unbounded.
  it("the result is its own fixed point, and the facts are the stored body", () => {
    const twoStrangers = lossesOf({ "a.b": limits.lossCount, "c.d": limits.lossCount });
    expect(twoStrangers).toEqual({ other: limits.lossCount });
    expect(lossesOf(twoStrangers)).toEqual(twoStrangers);

    const aboveCap = Object.fromEntries(lossReasons.map(reason => [reason, limits.lossCount * 3]));
    const capped = lossesOf(aboveCap);
    expect(Object.values(capped ?? {})).toEqual(lossReasons.map(() => limits.lossCount));
    expect(lossesOf(capped)).toEqual(capped);

    const raw = {
      ...rawPacketOf(),
      dropped: 1,
      droppedBy: { ...aboveCap, "a.b": limits.lossCount, "c.d": limits.lossCount }
    };
    const result = okOf(checkPacket(raw, schema, defaultSwitches));
    const storedBody = JSON.stringify(result.packet);
    const again = factsOf(JSON.parse(storedBody) as Packet, schema).facts;
    expect(reasonFacts(result.facts)).toEqual(reasonFacts(again));
    const stored = result.packet.droppedBy ?? {};
    for (const [, reason, , count] of reasonFacts(result.facts)) {
      expect(count, reason).toBe(stored[reason as keyof LossCounts]);
    }
    expect(reasonFacts(result.facts)).toHaveLength(lossReasons.length + 1);
  });
});

describe("lossesOf: hostile input", () => {
  // Catches a throw in the ingest path or on the phone (rule 1): every junk value gives `undefined`.
  it("junk never throws", () => {
    const throwing = Object.defineProperty({}, "records.off", {
      enumerable: true,
      get() {
        throw new Error("getter");
      }
    });
    const hostileKeys = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys");
        }
      }
    );
    const hostileDescriptor = new Proxy(
      { "records.off": 1 },
      {
        getOwnPropertyDescriptor() {
          throw new Error("descriptor");
        }
      }
    );
    for (const junk of [
      {},
      [],
      [1],
      JSON.parse("null"),
      undefined,
      3,
      "records.off",
      true,
      throwing,
      hostileKeys,
      hostileDescriptor
    ]) {
      expect(lossesOf(junk)).toBeUndefined();
    }
  });
});

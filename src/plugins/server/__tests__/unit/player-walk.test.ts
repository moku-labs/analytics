// The walk of one player's id ranges (`walkOf`), oldest first for `players.export` and
// `players.delete`, newest first for `players.history`: at most `playerCallIds` ids a call, and a
// chain of calls that covers every id of the held days exactly once.
import { describe, expect, it } from "vitest";
import { walkOf } from "../../players/api";
import { playerCallIds } from "../../store";

const twoDays = [
  { from: 1, to: 10 },
  { from: 60_000, to: 60_010 }
];
const wide = [{ from: 1, to: 120_001 }];

/** Every id of ranges, in the order of the ranges, each range lowest id first. */
function idsOf(ranges: readonly { from: number; to: number }[]): number[] {
  return ranges.flatMap(range =>
    Array.from({ length: range.to - range.from }, (_, index) => range.from + index)
  );
}

/** The ranges of each call of a newest-first chain, from no cursor until no `next`. */
function chainOf(ranges: readonly { from: number; to: number }[]) {
  const calls: { from: number; to: number }[][] = [];
  let cursor: string | undefined;
  do {
    const walk = walkOf(ranges, cursor, "newest");
    if (!walk) throw new Error("refused a cursor it gave");
    calls.push(walk.ranges);
    cursor = walk.next === undefined ? undefined : String(walk.next);
  } while (cursor !== undefined);
  return calls;
}

describe("players: the walk of the id ranges", () => {
  // Catches a change of the export's walk through the new parameter: a default that is not
  // "oldest", or an "oldest" branch that is no longer today's code path.
  it('walkOf oldest first is what it was: the default order and "oldest" give the same ranges and next start', () => {
    expect(walkOf(twoDays)).toEqual({ ranges: [{ from: 1, to: 10 }], next: 60_000 });
    expect(walkOf(twoDays, "60000")).toEqual({ ranges: [{ from: 60_000, to: 60_010 }] });
    expect(walkOf(wide)).toEqual({ ranges: [{ from: 1, to: 50_001 }], next: 50_001 });
    expect(walkOf(twoDays, undefined, "oldest")).toEqual(walkOf(twoDays));
    expect(walkOf(twoDays, "60000", "oldest")).toEqual(walkOf(twoDays, "60000"));
    expect(walkOf(wide, undefined, "oldest")).toEqual(walkOf(wide));
  });

  // Catches a newest walk that starts at the bottom, reads the id of the cursor again (the cursor
  // is the first id not to read), cuts the window at the wrong place, or gives the next cursor of
  // the oldest walk.
  it("walkOf newest first walks down from the top, playerCallIds ids a call; the cursor is the first id not to read", () => {
    expect(walkOf(twoDays, undefined, "newest")).toEqual({
      ranges: [{ from: 60_000, to: 60_010 }],
      next: 10
    });
    expect(walkOf(twoDays, "10", "newest")).toEqual({ ranges: [{ from: 1, to: 10 }] });
    expect(walkOf(wide, undefined, "newest")).toEqual({
      ranges: [{ from: 70_001, to: 120_001 }],
      next: 70_001
    });
    expect(walkOf(wide, "70001", "newest")).toEqual({
      ranges: [{ from: 20_001, to: 70_001 }],
      next: 20_001
    });
    expect(walkOf(wide, "20001", "newest")).toEqual({ ranges: [{ from: 1, to: 20_001 }] });
  });

  // Catches a chain that skips the ids at a window's edge, reads one twice, reads ids of a gap
  // between days, or returns a call's ranges oldest first.
  it("walkOf newest first: a chain of calls covers every id of the ranges exactly once", () => {
    const ranges = [
      { from: 5, to: 40 },
      { from: 90, to: 400 },
      { from: 1000, to: 1000 + 2 * playerCallIds + 777 },
      { from: 200_000, to: 200_003 }
    ];
    const calls = chainOf(ranges);
    expect(calls.length).toBeGreaterThan(2);
    for (const call of calls) {
      const froms = call.map(range => range.from);
      expect(froms).toEqual(froms.toSorted((left, right) => right - left));
      const top = Math.max(...call.map(range => range.to));
      expect(top - Math.min(...froms)).toBeLessThanOrEqual(playerCallIds);
    }
    // Every id read, in call order, is every held id from the top down, each once.
    const read = calls.flatMap(call => idsOf(call.toReversed()).toReversed());
    expect(read).toEqual(idsOf(ranges).toReversed());
  });

  // Catches a cursor that is not a row id passing into `Number` (NaN, an exponent, a negative
  // bound, a number past 16 digits) in either order.
  it("walkOf refuses a cursor that is not 1 to 16 digits in both orders", () => {
    for (const cursor of ["abc", "1e3", "-5", "12345678901234567", "", " 5"]) {
      expect(walkOf(twoDays, cursor), cursor).toBeUndefined();
      expect(walkOf(twoDays, cursor, "newest"), cursor).toBeUndefined();
    }
  });
});

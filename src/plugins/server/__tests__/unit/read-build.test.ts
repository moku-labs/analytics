/* oxlint-disable unicorn/no-null -- `commit: null` is the wire value under test */
// `buildOf`: the build and the commit of a row, read from the stored packet body. The body is
// stored JSON, so what it holds is checked at run time.
import { describe, expect, it } from "vitest";
import { buildOf } from "../../read/records";
import type { StoredPacket } from "../../types";

/** A stored packet whose `from` is the usual one with the given keys laid over it. */
function storedWith(from: Record<string, unknown>): StoredPacket {
  return {
    packet: "p-7f3a",
    schema: "1-0-0",
    sentAfter: 100,
    from: {
      game: "memory-missing",
      version: "1.0.3",
      build: 31,
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      locale: "ru",
      region: "UA",
      ...from
    },
    session: { id: "s-91c2", sample: 1 },
    records: [],
    dropped: 0,
    receivedAt: 1_765_000_000_000
  } as StoredPacket;
}

describe("buildOf", () => {
  // Catches a commit read as it stands (a number, a wrong case, 6 or 8 characters, an empty text,
  // `null`) instead of checked, and a valid one, `-dirty` included, that is lost.
  it.each([
    ["a1b2c3d", "a1b2c3d"],
    ["a1b2c3d-dirty", "a1b2c3d-dirty"],
    ["A1B2C3D", null],
    ["a1b2c3", null],
    ["a1b2c3d4", null],
    [1_234_567, null],
    ["", null],
    [null, null],
    [undefined, null]
  ])("buildOf: a stored from.commit %j reads %j", (commit, expected) => {
    expect(buildOf(storedWith({ commit })).commit).toBe(expected);
  });

  // Catches a body with no commit key read as a missing key or as `undefined`: the row always has
  // the key, `null`.
  it("buildOf: a body with no commit key gives commit null, the key present", () => {
    const found = buildOf(storedWith({}));
    expect(found).toEqual({ build: 31, commit: null });
    expect("commit" in found).toBe(true);
  });

  // Catches a build passed through unchecked (a fraction, a text, a missing key) instead of the
  // `0` of a game with no build number, and a whole build changed on the way.
  it.each([
    [31, 31],
    [202_612_121_530, 202_612_121_530],
    [0, 0],
    [3.5, 0],
    ["31", 0],
    [null, 0],
    [Number.NaN, 0],
    [undefined, 0]
  ])("buildOf: a stored from.build %j reads %j", (build, expected) => {
    expect(buildOf(storedWith({ build })).build).toBe(expected);
  });
});

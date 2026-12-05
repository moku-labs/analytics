import { describe, expect, it } from "vitest";
import { isCrash, keptAt } from "../../sample";
import { base64url, sha256, utf8 } from "../../sign";

const ids = Array.from({ length: 10_000 }, (_, index) =>
  base64url(sha256(utf8(`player ${index}`))).slice(0, 22)
);

describe("keptAt: 1 in 5 is inside 1 in 2", () => {
  // Catches a hash compared the wrong way (keeping 4 of 5), a threshold that ignores n, and
  // sets of 1 in 5 and 1 in 2 that are not nested, which would break player counts when the
  // console moves the sampling.
  it("keeps about 1 / n of 10 000 ids, and every id kept at 5 is kept at 2", () => {
    const keptAtTwo = ids.filter(id => keptAt(id, 2));
    const keptAtFive = ids.filter(id => keptAt(id, 5));

    expect(ids.every(id => keptAt(id, 1))).toBe(true);
    expect(Math.abs(keptAtTwo.length / ids.length - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(keptAtFive.length / ids.length - 0.2)).toBeLessThan(0.02);
    const two = new Set(keptAtTwo);
    expect(keptAtFive.every(id => two.has(id))).toBe(true);
  });

  // Catches an `n` below 1 that drops every player.
  it("keeps every player at n of 0 or less", () => {
    expect(ids.slice(0, 50).every(id => keptAt(id, 0))).toBe(true);
  });
});

describe("isCrash", () => {
  // Catches a crash-free share that counts the wrong statuses (O7 leaves `unhandled` out today).
  it("is true for crashed and abnormal only", () => {
    const statuses = ["ok", "exited", "unhandled", "crashed", "abnormal"];
    expect(statuses.filter(status => isCrash(status))).toEqual(["crashed", "abnormal"]);
  });
});

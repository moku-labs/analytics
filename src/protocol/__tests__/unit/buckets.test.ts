import { describe, expect, it } from "vitest";
import { bucketOf, edgeOf } from "../../buckets";

describe("bucketOf: 0, 1, 1.5, 2, 3 200 and a value past the last bucket", () => {
  // Catches a wrong scale (log10 or ln), a missing `1 +`, a value of 0 or less that is not bucket
  // 0, and a huge value that is not bounded to 63.
  it.each([
    [0, 2, 0],
    [-5, 2, 0],
    [1, 2, 1],
    [1.5, 2, 2],
    [2, 2, 3],
    [3200, 2, 24],
    [2 ** 40, 2, 63],
    [1.5, 1, 1],
    [2, 1, 2],
    [2 ** 70, 1, 63]
  ])("bucketOf(%d, %d) is %d", (value, perDoubling, bucket) => {
    expect(bucketOf(value, perDoubling)).toBe(bucket);
  });
});

describe("edgeOf: the edge of bucketOf(v) is at most v and the next edge is above it", () => {
  const values = [0, 0.3, 0.9, 1, 1.2, 1.5, 2, 3, 7.9, 100, 3200, 99_999, 1e6, 2 ** 30];

  // Catches an edge one bucket off, which puts every percentile of the read API in the wrong
  // bucket.
  it.each([1, 2])("for every value at %d per doubling", perDoubling => {
    for (const value of values) {
      const bucket = bucketOf(value, perDoubling);
      expect(edgeOf(bucket, perDoubling), `edge of ${value}`).toBeLessThanOrEqual(value);
      expect(edgeOf(bucket + 1, perDoubling), `next edge of ${value}`).toBeGreaterThan(value);
    }
  });

  // Catches a rounding of log2 that puts a value lying exactly on an edge into the bucket below.
  it.each([1, 2])("a value on an edge is in that bucket at %d per doubling", perDoubling => {
    for (let bucket = 1; bucket <= 62; bucket += 1) {
      expect(bucketOf(edgeOf(bucket, perDoubling), perDoubling)).toBe(bucket);
    }
  });
});

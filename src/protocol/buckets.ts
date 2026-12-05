/**
 * @file The log-scale buckets of the `dist.*` metrics (spec 04, "Distributions").
 */

/**
 * The bucket of a value: `0` for a value of 0 or less, else `1 + floor(log2(value) * perDoubling)`
 * bounded to `0..63`.
 *
 * @param _value - The value: milliseconds, seconds or a balance.
 * @param _perDoubling - Buckets per doubling: 2 for load and length, 1 for a balance.
 * @throws {Error} Always, until build stage 1.
 * @example
 * bucketOf(2, 2); // 3
 */
export function bucketOf(_value: number, _perDoubling: number): number {
  throw new Error("not implemented");
}

/**
 * The lower edge of a bucket: the smallest value `bucketOf` puts in it.
 *
 * @param _bucket - The bucket.
 * @param _perDoubling - Buckets per doubling, as given to `bucketOf`.
 * @throws {Error} Always, until build stage 1.
 * @example
 * edgeOf(3, 2); // 2
 */
export function edgeOf(_bucket: number, _perDoubling: number): number {
  throw new Error("not implemented");
}

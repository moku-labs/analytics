/**
 * @file The log-scale buckets of the `dist.*` metrics (spec 04, "Distributions"; N31, N32).
 */

const lastBucket = 63;

/**
 * Whether buckets per doubling is a number the scale can use.
 *
 * @param perDoubling - Buckets per doubling.
 * @returns Whether it is a positive finite number.
 */
function isScale(perDoubling: unknown): perDoubling is number {
  return typeof perDoubling === "number" && Number.isFinite(perDoubling) && perDoubling > 0;
}

/**
 * The lower edge of a bucket: the smallest value `bucketOf` puts in it. Bucket 0 starts at 0; a
 * bucket is bounded to `0..63`; a scale that is not a positive number gives 0.
 *
 * @param bucket - The bucket.
 * @param perDoubling - Buckets per doubling, as given to `bucketOf`.
 * @returns The lower edge.
 * @example
 * const middle = Math.sqrt(edgeOf(bucket, 2) * edgeOf(bucket + 1, 2)); // the p50 shown for a bucket
 */
export function edgeOf(bucket: number, perDoubling: number): number {
  if (typeof bucket !== "number" || !isScale(perDoubling) || !(bucket >= 1)) return 0;
  return 2 ** ((Math.min(Math.floor(bucket), lastBucket + 1) - 1) / perDoubling);
}

/**
 * The bucket of a value: `0` for a value of 0 or less, else `1 + floor(log2(value) * perDoubling)`
 * bounded to `0..63`. A value that lies on an edge goes into the bucket that edge starts, also when
 * `log2` rounds it below. Anything but a number, or a scale that is not a positive number, is 0.
 *
 * @param value - The value: milliseconds, seconds or a balance.
 * @param perDoubling - Buckets per doubling: 2 for load and length, 1 for a balance.
 * @returns The bucket, a whole number from 0 to 63.
 * @example
 * const k1 = String(bucketOf(firstScreenMs, 2)); // "24" for 3 200 ms
 */
export function bucketOf(value: number, perDoubling: number): number {
  if (typeof value !== "number" || !isScale(perDoubling) || !(value > 0)) return 0;
  const guess = 1 + Math.floor(Math.log2(value) * perDoubling);
  let bucket = Math.min(Math.max(guess, 0), lastBucket);
  while (bucket < lastBucket && edgeOf(bucket + 1, perDoubling) <= value) bucket += 1;
  while (bucket > 0 && edgeOf(bucket, perDoubling) > value) bucket -= 1;
  return bucket;
}

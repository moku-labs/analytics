/**
 * @file The wait on a store: a store that does not answer in time is not waited for.
 */

/**
 * Waits for a promise for at most `ms`. A promise that rejects, or does not settle in time, gives
 * `undefined`; its late answer is dropped. The timer is cleared when the promise settles.
 *
 * @param work - The call to the store.
 * @param ms - The longest wait, in milliseconds.
 * @returns What the promise gave, or `undefined`.
 * @example
 * const answer = await within(verify.apple(proof), limits.requestMs); // undefined when the store hangs
 */
export function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const settle = (value?: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(settle, ms);
    work.then(settle, () => settle());
  });
}

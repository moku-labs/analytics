/**
 * @file game plugin — the seams: the defaults over the page (`realSeams`), the default transport
 * from the protocol limits, `settings` that fills a shallow-merged config, the failing seams of
 * `chaos`, and the region of the device's settings (spec 04, "Region").
 */
import { limits } from "../../protocol";
import type { ChaosKind, Config, Seams, Settings, TransportSettings } from "./types";

/**
 * The body of every seam of the skeleton.
 *
 * @throws {Error} Always, until build stage 3.
 */
function notImplemented(): never {
  throw new Error("not implemented");
}

/**
 * The transport members of the default config: the protocol limits and `dev: "auto"`.
 *
 * @example
 * defaultTransport.records; // 300
 */
export const defaultTransport: TransportSettings = {
  records: limits.records,
  packetBytes: limits.packetBytes,
  queuePackets: limits.queuePackets,
  queueDays: limits.queueDays,
  storageBytes: limits.storageBytes,
  packetsPerDay: limits.packetsPerDay,
  requestMs: limits.requestMs,
  dev: "auto"
};

/**
 * The default seams: `globalThis.fetch`, `localStorage` under `moku.analytics.`, `Date.now`,
 * `performance.now`, `crypto.getRandomValues`, `crypto.subtle` and `navigator` (with
 * `__MOKU_NATIVE__` when the shell provides it). Each is defensive: a missing `localStorage` or
 * `crypto.subtle` gives a seam that does nothing or answers `false`, never a throw at load.
 *
 * @example
 * realSeams.ticks(); // performance.now(), for example 812.4
 */
export const realSeams: Seams = {
  fetch: notImplemented,
  storage: { get: notImplemented, set: notImplemented, remove: notImplemented },
  now: notImplemented,
  ticks: notImplemented,
  random: notImplemented,
  verify: notImplemented,
  device: notImplemented
};

/**
 * Fills every transport member and every seam the config left out from the defaults, and clamps a
 * transport number above the protocol limit down to it. The plugin reads `transport` and `seams`
 * only through it.
 *
 * @param _config - The plugin's config after the shallow merge.
 * @throws {Error} Always, until build stage 3.
 */
export function settings(_config: Readonly<Config>): Settings {
  throw new Error("not implemented");
}

/**
 * Seams in which every member fails in one way: `"throws"` (every call throws), `"stalls"`
 * (`fetch` and `verify` never settle), `"full"` (storage `set` throws a quota error, `get` returns
 * garbage), `"jumps"` (`now` goes a year back and a year forward on alternate calls). The "everything
 * breaks" mode for the game's own tests: the game must play on unchanged.
 *
 * @param _kind - How the seams fail.
 * @throws {Error} Always, until build stage 3.
 * @example
 * createApp({ plugins: [analyticsPlugin], pluginConfigs: { analytics: { project: "mm", seams: chaos("stalls") } } });
 */
export function chaos(_kind: ChaosKind): Seams {
  throw new Error("not implemented");
}

/**
 * The region subtag of a language tag, in capitals: exactly two letters, else `""`. A region is
 * never guessed from the language alone.
 *
 * @param _tag - A BCP 47 language tag, for example `navigator.language`.
 * @throws {Error} Always, until build stage 3.
 * @example
 * regionOf("zh-Hans-CN"); // "CN"
 */
export function regionOf(_tag: string): string {
  throw new Error("not implemented");
}

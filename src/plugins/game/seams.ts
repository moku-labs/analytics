/**
 * @file game plugin — the seams: the defaults over the page (`realSeams`), the default transport
 * from the protocol limits, `settings` that fills a shallow-merged config, the failing seams of
 * `chaos`, and the region of the device's settings (spec 04, "Region").
 */
import { base64url, fromBase64url, limits, utf8 } from "../../protocol";
import type {
  ChaosKind,
  Config,
  ContextSettings,
  Device,
  Seams,
  Settings,
  TransportSettings
} from "./types";
import { maxTextChars } from "./wire";

/** Every key the plugin keeps on the phone starts with it. */
const keyPrefix = "moku.analytics.";

/** A year in milliseconds: the size of a jump of `chaos("jumps")`. */
const yearMs = 365 * 86_400_000;

/** A region subtag: exactly two letters. */
const regionPattern = /^[a-z]{2}$/i;

/** The numeric transport members, each capped by the protocol limit of the same name. */
const numericKeys = [
  "records",
  "packetBytes",
  "queuePackets",
  "queueDays",
  "storageBytes",
  "packetsPerDay",
  "requestMs"
] as const;

/** The values of `transport.dev`. */
const devModes: ReadonlySet<unknown> = new Set(["auto", "log", "send"]);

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
 * A global object the page may have, read by name so that it type-checks whether the program has
 * the DOM types or only the workers types (which declare `crypto`, `navigator` and `performance`
 * as plain constants, not as members of `globalThis`).
 *
 * @param name - The global's name.
 * @returns The global, or `undefined` when it is missing or not an object.
 */
function pageGlobal<T extends object>(name: string): Partial<T> | undefined {
  const value: unknown = Reflect.get(globalThis, name);
  return typeof value === "object" && value !== null ? (value as Partial<T>) : undefined;
}

/**
 * The page's `localStorage`, or `undefined` where the page has none or refuses it.
 *
 * @returns The storage, if any.
 */
function pageStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sixteen random bytes: `crypto.getRandomValues`, or `Math.random` where the page has no crypto.
 *
 * @returns The bytes.
 */
function randomBytes(): Uint8Array {
  const bytes = new Uint8Array(16);
  const pageCrypto = pageGlobal<Crypto>("crypto");
  if (typeof pageCrypto?.getRandomValues === "function") {
    return pageCrypto.getRandomValues(bytes);
  }
  return bytes.map(() => Math.floor(Math.random() * 256));
}

/** The bytes of an uncompressed P-256 point: the raw form of the public time key. */
const rawKeyBytes = 65;

/**
 * Checks an ECDSA P-256 signature with `crypto.subtle`; `false` without it or on any fault. The
 * public key is the raw point in base64url (spec 03); the SPKI form in base64, which
 * `project:create` prints, is read too: it is told apart by its length.
 *
 * @param key - The public key, raw base64url or SPKI base64.
 * @param text - The signed text.
 * @param signature - The signature, base64url.
 * @returns Whether the signature holds.
 */
async function verifySignature(key: string, text: string, signature: string): Promise<boolean> {
  try {
    // Read the page's subtle crypto and decode the key and the signature; any missing one is `false`.
    const subtle = pageGlobal<Crypto>("crypto")?.subtle;
    const keyBytes = fromBase64url(key.replaceAll("+", "-").replaceAll("/", "_"));
    const signed = fromBase64url(signature);
    if (subtle === undefined || keyBytes === undefined || signed === undefined) return false;

    // Import the public key in the form its length tells.
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const format = keyBytes.length === rawKeyBytes ? "raw" : "spki";
    const publicKey = await subtle.importKey(format, Uint8Array.from(keyBytes), algorithm, false, [
      "verify"
    ]);

    // Check the signature over the text.
    const check = { name: "ECDSA", hash: "SHA-256" };
    return await subtle.verify(
      check,
      publicKey,
      Uint8Array.from(signed),
      Uint8Array.from(utf8(text))
    );
  } catch {
    return false;
  }
}

/**
 * The region subtag of a language tag, in capitals: exactly two letters, else `""`. A region is
 * never guessed from the language alone; nothing after a singleton (`x-…`) counts.
 *
 * @param tag - A BCP 47 language tag, for example `navigator.language`.
 * @returns The region, or `""`.
 * @example
 * regionOf("zh-Hans-CN"); // "CN"
 */
export function regionOf(tag: string): string {
  if (typeof tag !== "string") return "";
  for (const subtag of tag.split(/[-_]/).slice(1)) {
    if (subtag.length === 1) return "";
    if (regionPattern.test(subtag)) return subtag.toUpperCase();
  }
  return "";
}

/**
 * One field of the native shell's description, when the shell put one on the page. Each field is
 * read on its own, so one that throws does not take another with it.
 *
 * @param name - The field's name.
 * @returns Its value, or `undefined` with no shell, no such field or a read that throws.
 */
function shellField(name: string): unknown {
  try {
    const native: unknown = Reflect.get(globalThis, "__MOKU_NATIVE__");
    return typeof native === "object" && native !== null ? Reflect.get(native, name) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The fields of the native shell's description the plugin reads: `region` and `device`.
 *
 * @returns The two fields, `undefined` where the shell has none.
 */
function nativeShell(): Record<string, unknown> {
  return { region: shellField("region"), device: shellField("device") };
}

/**
 * The model the shell names: a text that is not empty after trimming, cut to the envelope text
 * length. The comma of an Apple identifier (`"iPhone15,2"`) becomes a dot, because envelope text has
 * no comma and the packet would carry `"iPhone152"`.
 *
 * @param value - The shell's `device.model`.
 * @returns The model, or `undefined` when the shell names none.
 */
function modelOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const model = value.trim().replaceAll(",", ".").slice(0, maxTextChars);
  return model === "" ? undefined : model;
}

/**
 * A memory size a source gave: a finite number above 0.
 *
 * @param value - The shell's `device.ramGb` or the page's `navigator.deviceMemory`.
 * @returns The size in GB, or `undefined`.
 */
function gigabytesOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** What the native shell names of the phone: each member only when the shell has it. */
type ShellDevice = { model?: string; ramGb?: number };

/**
 * The model and the memory the native shell names in its `device` (native 0.3.29 and later; the
 * installed memory rounded up to a whole GB). An older shell has `device: null` or no `ramGb`:
 * each field it does not name is left out. Only these two fields are read.
 *
 * @param native - The native shell's description.
 * @returns What the shell names.
 */
function shellDevice(native: Record<string, unknown>): ShellDevice {
  const device: unknown = native.device;
  if (typeof device !== "object" || device === null) return {};

  try {
    // Read the two fields; a field that throws on read gives nothing.
    const model = modelOf(Reflect.get(device, "model"));
    const ramGb = gigabytesOf(Reflect.get(device, "ramGb"));

    // Keep only what the shell names.
    const found: ShellDevice = {};
    if (model !== undefined) found.model = model;
    if (ramGb !== undefined) found.ramGb = ramGb;
    return found;
  } catch {
    return {};
  }
}

/**
 * The region: of `navigator.language`, else of the first of `navigator.languages` that has one,
 * else the shell's `region`, else `""`.
 *
 * @param page - What the page's `navigator` says.
 * @param native - The native shell's description.
 * @returns Two capital letters, or `""`.
 */
function regionFrom(page: Partial<Navigator>, native: Record<string, unknown>): string {
  const tags = [page.language ?? "", ...(page.languages ?? [])];
  const found = tags.map(tag => regionOf(tag)).find(region => region !== "");
  if (found !== undefined) return found;
  return typeof native.region === "string" && regionPattern.test(native.region)
    ? native.region.toUpperCase()
    : "";
}

/**
 * The platform, the OS version and the model from a user agent.
 *
 * @param agent - `navigator.userAgent`.
 * @returns What it says.
 */
function fromAgent(agent: string): Pick<Device, "platform" | "os" | "device"> {
  const android = /Android (\d+(?:\.\d+)*)(?:; ([^;)]+?))?(?: Build\/|[;)])/.exec(agent);
  // oxlint-disable-next-line unicorn/no-null -- `device` is `null` where the page cannot read it (contract 01)
  if (android) return { platform: "android", os: android[1] ?? "", device: android[2] ?? null };
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/.exec(agent);
  // oxlint-disable-next-line unicorn/no-null -- `device` is `null` where the page cannot read it (contract 01)
  if (ios) return { platform: "ios", os: `${ios[1]}.${ios[2]}`, device: null };
  // oxlint-disable-next-line unicorn/no-null -- `device` is `null` where the page cannot read it (contract 01)
  return { platform: "web", os: "", device: null };
}

/**
 * What the phone says about itself. The model and the memory come from the native shell's `device`
 * first, each on its own; a field the shell does not name comes from the page as before: the model
 * of an Android user agent and `navigator.deviceMemory` (Chrome's, coarse: 4 on a 6 GB phone). An
 * iPhone names both only through the shell.
 *
 * @returns The device.
 */
function readDevice(): Device {
  // Read the page and the shell.
  const page: Partial<Navigator> & { deviceMemory?: unknown } =
    pageGlobal<Navigator>("navigator") ?? {};
  const native = nativeShell();
  const shell = shellDevice(native);
  const agent = fromAgent(page.userAgent ?? "");

  // The shell's value first, then the page's.
  return {
    ...agent,
    device: shell.model ?? agent.device,
    // oxlint-disable-next-line unicorn/no-null -- `ramGb` is `null` where unknown (contract 01)
    ramGb: shell.ramGb ?? gigabytesOf(page.deviceMemory) ?? null,
    locale: page.language ?? "",
    region: regionFrom(page, native)
  };
}

/**
 * Posts with the page's `fetch` as a CORS-simple request: `text/plain`, no custom header.
 *
 * @param url - The request URL.
 * @param init - The method, the body and the abort signal.
 * @param init.method - The HTTP method.
 * @param init.body - The exact body text.
 * @param init.signal - The abort signal of the time limit.
 * @returns The response.
 */
function pageFetch(
  url: string,
  init: { method: string; body?: string; signal: AbortSignal }
): Promise<{ status: number; text(): Promise<string> }> {
  if (typeof globalThis.fetch !== "function") return Promise.reject(new TypeError("no fetch"));
  const headers = { "content-type": "text/plain;charset=UTF-8" };
  const request: RequestInit = { method: init.method, signal: init.signal, headers };
  if (init.body !== undefined) request.body = init.body;
  return globalThis.fetch(url, request);
}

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
  fetch: pageFetch,
  storage: {
    // oxlint-disable-next-line unicorn/no-null -- the seam answers as localStorage does
    get: key => pageStorage()?.getItem(keyPrefix + key) ?? null,
    set: (key, value) => pageStorage()?.setItem(keyPrefix + key, value),
    remove: key => pageStorage()?.removeItem(keyPrefix + key)
  },
  now: () => Date.now(),
  ticks: () => pageGlobal<Performance>("performance")?.now?.() ?? Date.now(),
  random: () => base64url(randomBytes()),
  verify: verifySignature,
  device: readDevice
};

/**
 * The transport of a config: each number the game set and above 0, capped by the protocol limit;
 * the rest from the limits.
 *
 * @param given - `config.transport`.
 * @returns Every transport member.
 */
function transportOf(given: Partial<TransportSettings>): TransportSettings {
  const filled: TransportSettings = { ...defaultTransport };
  for (const key of numericKeys) {
    const value = given[key];
    if (typeof value === "number" && value > 0) filled[key] = Math.min(value, limits[key]);
  }
  if (devModes.has(given.dev) && given.dev !== undefined) filled.dev = given.dev;
  return filled;
}

/**
 * The seams of a config: each member the game set, the rest from `realSeams`.
 *
 * @param given - `config.seams`.
 * @returns Every seam.
 */
function seamsOf(given: Partial<Seams>): Seams {
  return {
    fetch: given.fetch ?? realSeams.fetch,
    storage: given.storage ?? realSeams.storage,
    now: given.now ?? realSeams.now,
    ticks: given.ticks ?? realSeams.ticks,
    random: given.random ?? realSeams.random,
    verify: given.verify ?? realSeams.verify,
    device: given.device ?? realSeams.device
  };
}

/** The numeric context members, each defaulting to the protocol limit of the same name. */
const contextKeys = ["bytes", "nodes", "text", "depth", "inputs", "logs", "uiDepth"] as const;

/**
 * The context bounds of the default config: the protocol limits and `enabled: true`.
 *
 * @example
 * defaultContext.nodes; // 4000
 */
export const defaultContext: ContextSettings = {
  enabled: true,
  bytes: limits.context.bytes,
  nodes: limits.context.nodes,
  text: limits.context.text,
  depth: limits.context.depth,
  inputs: limits.context.inputs,
  logs: limits.context.logs,
  uiDepth: limits.context.uiDepth
};

/**
 * The context bounds of a config: each number the game set, finite and 0 or more, rounded down;
 * `bytes` and `nodes` clamped to the protocol ceilings; the rest from the limits.
 *
 * @param given - `config.context`.
 * @returns Every context bound.
 */
function contextOf(given: Partial<ContextSettings>): ContextSettings {
  const filled: ContextSettings = { ...defaultContext };
  for (const key of contextKeys) {
    const value = given[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      filled[key] = Math.floor(value);
    }
  }
  filled.bytes = Math.min(filled.bytes, limits.context.maxBytes);
  filled.nodes = Math.min(filled.nodes, limits.context.maxNodes);
  if (typeof given.enabled === "boolean") filled.enabled = given.enabled;
  return filled;
}

/**
 * Fills every transport member, every seam and every context bound the config left out from the
 * defaults, and clamps a number above its protocol limit down to it. The plugin reads `transport`,
 * `seams` and `context` only through it. Never throws: a config it cannot read gives the defaults.
 *
 * @param config - The plugin's config after the shallow merge.
 * @returns The transport, the seams and the context bounds.
 * @example
 * settings({ ...config, transport: { dev: "log" } }).transport.records; // 300
 */
export function settings(config: Readonly<Config>): Settings {
  try {
    return {
      transport: transportOf(config.transport ?? {}),
      seams: seamsOf(config.seams ?? {}),
      context: contextOf(config.context ?? {})
    };
  } catch {
    return { transport: { ...defaultTransport }, seams: realSeams, context: { ...defaultContext } };
  }
}

/**
 * Seams that work without the page: memory storage, the system clocks, random ids, a network that
 * is never reached and a check that answers `false`. The base `chaos` breaks one way.
 *
 * @returns The seams.
 */
function inertSeams(): Seams {
  const memory = new Map<string, string>();
  return {
    fetch: () => Promise.reject(new TypeError("chaos: the network is not reached")),
    storage: {
      // oxlint-disable-next-line unicorn/no-null -- the seam answers as localStorage does
      get: key => memory.get(key) ?? null,
      set: (key, value) => {
        memory.set(key, value);
      },
      remove: key => {
        memory.delete(key);
      }
    },
    now: () => Date.now(),
    ticks: realSeams.ticks,
    random: realSeams.random,
    verify: () => Promise.resolve(false),
    // oxlint-disable-next-line unicorn/no-null -- `device` and `ramGb` are `null` where unknown
    device: () => ({ platform: "web", os: "", device: null, ramGb: null, locale: "", region: "" })
  };
}

/**
 * Throws the error of `chaos("throws")`.
 *
 * @throws {Error} Always.
 */
function fail(): never {
  throw new Error("chaos: the seam throws");
}

/**
 * Seams in which every call throws.
 *
 * @returns The seams.
 */
function throwingSeams(): Seams {
  return {
    fetch: fail,
    storage: { get: fail, set: fail, remove: fail },
    now: fail,
    ticks: fail,
    random: fail,
    verify: fail,
    device: fail
  };
}

/**
 * A promise that never settles: the network of `chaos("stalls")`.
 *
 * @returns The promise.
 */
function never(): Promise<never> {
  return new Promise<never>(() => {
    // never settles
  });
}

/**
 * The storage `set` of `chaos("full")`: always a quota error.
 *
 * @throws {Error} Always, named `QuotaExceededError`.
 */
function quota(): void {
  throw Object.assign(new Error("chaos: the storage is full"), { name: "QuotaExceededError" });
}

/** The storage `remove` of `chaos("full")`: does nothing. */
function nothing(): void {
  // nothing to remove
}

/**
 * Seams in which every member fails in one way: `"throws"` (every call throws), `"stalls"`
 * (`fetch` and `verify` never settle), `"full"` (storage `set` throws a quota error, `get` returns
 * garbage), `"jumps"` (`now` goes a year back and a year forward on alternate calls). The members a
 * kind does not break work without the page and never reach the network. The "everything breaks"
 * mode for the game's own tests: the game must play on unchanged.
 *
 * @param kind - How the seams fail.
 * @returns The failing seams.
 * @example
 * createApp({ plugins: [analyticsPlugin], pluginConfigs: { analytics: { project: "mm", seams: chaos("stalls") } } });
 */
export function chaos(kind: ChaosKind): Seams {
  if (kind === "throws") return throwingSeams();
  const base = inertSeams();
  if (kind === "stalls") return { ...base, fetch: never, verify: never };
  if (kind === "full") {
    return { ...base, storage: { get: () => "\u0000{garbage", set: quota, remove: nothing } };
  }
  let back = false;
  const now = () => {
    back = !back;
    return Date.now() + (back ? -yearMs : yearMs);
  };
  return { ...base, now };
}

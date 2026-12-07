/* oxlint-disable unicorn/no-null -- `null` is the wire value of an absent device field and what localStorage answers for a missing key */
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64url, limits, utf8 } from "../../../../protocol";
import {
  chaos,
  defaultContext,
  defaultTransport,
  realSeams,
  regionOf,
  settings
} from "../../seams";
import { configOf, fakeSeams } from "../fixtures/scope";

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, "localStorage");
});

/** A `localStorage` over a map. */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key)
  };
}

describe("realSeams over the page", () => {
  // Catches keys written without the plugin's prefix (a game's own save collides with the queue),
  // a missing key read as "" or undefined (the queue parses it), and a remove that leaves the key.
  it("storage keeps its keys under moku.analytics. and answers null for a key it has not got", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    realSeams.storage.set("queue", "[1]");
    expect([...storage.map]).toEqual([["moku.analytics.queue", "[1]"]]);
    expect(realSeams.storage.get("queue")).toBe("[1]");
    expect(realSeams.storage.get("other")).toBeNull();
    realSeams.storage.remove("queue");
    expect(storage.map.size).toBe(0);
  });

  // Catches a game on a page that refuses storage (private mode, a sandboxed frame throws on the
  // property read) crashing in load, and a missing storage that answers anything but "nothing".
  it("a page with no localStorage, or one that throws on access, gives a storage that does nothing", () => {
    for (const install of [
      () => {},
      () =>
        Object.defineProperty(globalThis, "localStorage", {
          configurable: true,
          get() {
            throw new Error("SecurityError");
          }
        })
    ]) {
      install();
      expect(realSeams.storage.get("queue")).toBeNull();
      expect(() => realSeams.storage.set("queue", "[]")).not.toThrow();
      expect(() => realSeams.storage.remove("queue")).not.toThrow();
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  // Catches ticks that read a clock the page has not got (a throw at load), and a page clock
  // that is ignored for Date.now (the time to the first screen is then wrong).
  it("ticks is performance.now, and Date.now where the page has none", () => {
    vi.stubGlobal("performance", { now: () => 42.5 });
    expect(realSeams.ticks()).toBe(42.5);
    vi.stubGlobal("performance", {});
    expect(Math.abs(realSeams.ticks() - Date.now())).toBeLessThan(1000);
    vi.stubGlobal("performance", undefined);
    expect(Math.abs(realSeams.ticks() - Date.now())).toBeLessThan(1000);
  });

  // Catches a player id that is not 22 characters of base64url (the server refuses it), the same
  // id twice (every player is one player), and a page without crypto that throws instead of
  // falling back.
  it("random is 16 bytes of base64url, from the page's crypto or from Math.random without it", () => {
    const pattern = /^[\w-]{22}$/;
    const withCrypto = [realSeams.random(), realSeams.random()];
    expect(withCrypto.every(id => pattern.test(id))).toBe(true);
    expect(withCrypto[0]).not.toBe(withCrypto[1]);
    vi.stubGlobal("crypto", undefined);
    const without = [realSeams.random(), realSeams.random()];
    expect(without.every(id => pattern.test(id))).toBe(true);
    expect(without[0]).not.toBe(without[1]);
  });

  // Catches a device read that throws on a page with no navigator, a phone model made up for an
  // iPhone, an Android with no model read as "undefined", and a RAM value that is not a number.
  it("device reads iOS and a model-less Android, and tolerates a missing or odd navigator", () => {
    vi.stubGlobal("navigator", undefined);
    expect(realSeams.device()).toEqual({
      platform: "web",
      os: "",
      device: null,
      ramGb: null,
      locale: "",
      region: ""
    });
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15",
      language: "en-GB",
      languages: [],
      deviceMemory: Number.POSITIVE_INFINITY
    });
    expect(realSeams.device()).toEqual({
      platform: "ios",
      os: "17.4",
      device: null,
      ramGb: null,
      locale: "en-GB",
      region: "GB"
    });
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 9) AppleWebKit/537.36",
      language: "en",
      deviceMemory: "4"
    });
    expect(realSeams.device()).toMatchObject({ platform: "android", os: "9", device: null });
    expect(realSeams.device().ramGb).toBeNull();
  });

  // Catches a region taken from the native shell when the page's language already names one, a
  // shell region that is not two letters sent on, and a shell that is not an object read as one.
  it("device falls back to the native shell's region only when the languages name none", () => {
    vi.stubGlobal("navigator", { language: "en", languages: ["en"], userAgent: "" });
    vi.stubGlobal("__MOKU_NATIVE__", { region: "ua" });
    expect(realSeams.device().region).toBe("UA");
    vi.stubGlobal("navigator", { language: "de-AT", languages: [], userAgent: "" });
    expect(realSeams.device().region).toBe("AT");
    vi.stubGlobal("navigator", { language: "en", languages: [], userAgent: "" });
    vi.stubGlobal("__MOKU_NATIVE__", { region: "ukr" });
    expect(realSeams.device().region).toBe("");
    vi.stubGlobal("__MOKU_NATIVE__", { region: 7 });
    expect(realSeams.device().region).toBe("");
    vi.stubGlobal("__MOKU_NATIVE__", "ua");
    expect(realSeams.device().region).toBe("");
  });

  // Catches a region guessed from a private-use or singleton subtag ("en-x-us"), a "_" separator
  // that is not split, and a tag that is not text taking the page down.
  it("regionOf reads the first two-letter subtag and stops at a singleton", () => {
    expect(regionOf("de_AT")).toBe("AT");
    expect(regionOf("en-x-us")).toBe("");
    expect(regionOf("en-Latn")).toBe("");
    expect(regionOf(undefined as never)).toBe("");
  });

  // Catches a fetch seam that sends JSON (a CORS preflight on every packet), drops the body or
  // the abort signal, adds a body to a GET, and a page with no fetch that throws instead of
  // rejecting (the queue would see a crash, not a failed send).
  it("fetch posts text/plain with the signal and the body, and rejects where the page has no fetch", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { status: 204, text: async () => "" };
    });
    const signal = new AbortController().signal;
    const posted = await realSeams.fetch("https://a.test/in", {
      method: "POST",
      body: "{}",
      signal
    });
    await realSeams.fetch("https://a.test/time", { method: "GET", signal });
    expect(posted.status).toBe(204);
    expect(calls[0]?.init).toEqual({
      method: "POST",
      signal,
      headers: { "content-type": "text/plain;charset=UTF-8" },
      body: "{}"
    });
    expect(calls[1]?.init).not.toHaveProperty("body");
    vi.stubGlobal("fetch", undefined);
    await expect(realSeams.fetch("https://a.test/in", { method: "GET", signal })).rejects.toThrow(
      "no fetch"
    );
  });
});

/** A fresh P-256 pair, its public key as raw base64url and as SPKI base64, and a signature. */
async function signed(text: string) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      Uint8Array.from(utf8(text))
    )
  );
  return {
    raw: base64url(raw),
    spki: btoa(String.fromCodePoint(...spki)),
    signature: base64url(signature)
  };
}

describe("realSeams.verify", () => {
  // Catches a check that accepts any signature, one that rejects the SPKI form `project:create`
  // prints (every game would then see an unverified clock), a changed text that still verifies,
  // and a fault (garbage key, garbage signature, no crypto) that throws instead of answering false.
  it("accepts a valid signature under the raw or the SPKI key, and is false for anything else", async () => {
    const proof = await signed("nonce.1700000000");
    expect(await realSeams.verify(proof.raw, "nonce.1700000000", proof.signature)).toBe(true);
    expect(await realSeams.verify(proof.spki, "nonce.1700000000", proof.signature)).toBe(true);
    expect(await realSeams.verify(proof.raw, "nonce.1700000001", proof.signature)).toBe(false);
    expect(await realSeams.verify("***", "nonce.1700000000", proof.signature)).toBe(false);
    expect(await realSeams.verify(proof.raw, "nonce.1700000000", "***")).toBe(false);
    expect(await realSeams.verify("AAAA", "nonce.1700000000", proof.signature)).toBe(false);
    vi.stubGlobal("crypto", undefined);
    expect(await realSeams.verify(proof.raw, "nonce.1700000000", proof.signature)).toBe(false);
    vi.stubGlobal("crypto", {});
    expect(await realSeams.verify(proof.raw, "nonce.1700000000", proof.signature)).toBe(false);
  });
});

describe("settings", () => {
  // Catches a transport number of 0, a negative one or a text taken as the game's choice (the
  // queue would hold nothing), a dev mode nobody defined, and a config that throws on read taking
  // the plugin down at load.
  it("keeps the defaults for a number that is not above 0 and a dev mode that is unknown, and never throws", () => {
    const fake = fakeSeams();
    const odd = settings({
      ...configOf(fake),
      transport: { records: 0, queueDays: -3, requestMs: "9" as never, dev: "fast" as never }
    });
    expect(odd.transport).toEqual(defaultTransport);
    const small = settings({ ...configOf(fake), transport: { records: 50, dev: "send" } });
    expect(small.transport).toMatchObject({ records: 50, dev: "send" });
    const broken = settings({
      get transport(): never {
        throw new Error("unreadable");
      }
    } as never);
    expect(broken).toEqual({
      transport: defaultTransport,
      seams: realSeams,
      context: defaultContext
    });
    expect(broken.transport).not.toBe(defaultTransport);
  });

  // Catches a context bound the config cannot change, a value over the server's ceilings sent
  // anyway (the server would drop the whole context), and a junk value taken as a bound.
  it("context: each bound follows the config, bytes and nodes clamp to the ceilings, junk keeps the default", () => {
    const fake = fakeSeams();
    expect(settings(configOf(fake)).context).toEqual({
      enabled: true,
      bytes: 24_000,
      nodes: 4000,
      text: 200,
      depth: 10,
      inputs: 10,
      logs: 30,
      uiDepth: 4
    });
    const changed = {
      enabled: false,
      bytes: 1000,
      nodes: 50,
      text: 20,
      depth: 3,
      inputs: 0,
      logs: 2,
      uiDepth: 0
    };
    expect(settings({ ...configOf(fake), context: changed }).context).toEqual(changed);
    const over = settings({
      ...configOf(fake),
      context: { bytes: 90_000, nodes: 50_000, text: 5000 }
    });
    expect(over.context).toMatchObject({
      bytes: limits.context.maxBytes,
      nodes: limits.context.maxNodes,
      text: 5000
    });
    const junk = {
      bytes: Number.NaN,
      nodes: -1,
      text: Number.POSITIVE_INFINITY,
      depth: "4" as never,
      logs: 2.7,
      enabled: "no" as never
    };
    expect(settings({ ...configOf(fake), context: junk }).context).toEqual({
      ...defaultContext,
      logs: 2
    });
  });
});

describe("chaos", () => {
  // Catches a "throws" kind that leaves one member working (a game's test would then pass on a
  // path the real failure breaks).
  it("throws: every member of every seam throws", async () => {
    const seams = chaos("throws");
    const calls = [
      () => seams.fetch("https://x.test", { method: "GET", signal: new AbortController().signal }),
      () => seams.storage.get("k"),
      () => seams.storage.set("k", "v"),
      () => seams.storage.remove("k"),
      () => seams.now(),
      () => seams.ticks(),
      () => seams.random(),
      () => seams.verify("k", "t", "s"),
      () => seams.device()
    ];
    for (const call of calls) expect(call).toThrow("chaos: the seam throws");
  });

  // Catches kinds that break more than their own member (the "stalls" game would lose its storage
  // too) and a base that reaches the real network or says a signature is good.
  it("the other kinds break their own member and leave the rest working without the page", async () => {
    const stalls = chaos("stalls");
    stalls.storage.set("k", "v");
    expect(stalls.storage.get("k")).toBe("v");
    expect(stalls.storage.get("missing")).toBeNull();
    stalls.storage.remove("k");
    expect(stalls.storage.get("k")).toBeNull();
    const verdict = await Promise.race([
      stalls.verify("k", "t", "s"),
      new Promise(resolve => setTimeout(() => resolve("stalled"), 10))
    ]);
    expect(verdict).toBe("stalled");

    const full = chaos("full");
    expect(full.storage.get("queue")).toBe("\u0000{garbage");
    expect(() => full.storage.remove("queue")).not.toThrow();
    expect(await full.verify("k", "t", "s")).toBe(false);
    await expect(
      full.fetch("https://x.test", { method: "GET", signal: new AbortController().signal })
    ).rejects.toThrow("chaos: the network is not reached");

    const jumps = chaos("jumps");
    expect(jumps.device()).toEqual({
      platform: "web",
      os: "",
      device: null,
      ramGb: null,
      locale: "",
      region: ""
    });
    expect(typeof jumps.ticks()).toBe("number");
    expect(jumps.random()).toMatch(/^[\w-]{22}$/);
  });
});

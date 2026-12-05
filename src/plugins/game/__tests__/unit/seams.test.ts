import { afterEach, describe, expect, it, vi } from "vitest";
import { chaos, realSeams, settings } from "../../seams";
import { configOf, fakeSeams } from "../fixtures/scope";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The region the device reads from a page with this language.
 *
 * @param language - `navigator.language`.
 * @param languages - `navigator.languages`.
 * @returns The region.
 */
const regionFor = (language: string, languages: string[] = []) => {
  vi.stubGlobal("navigator", { language, languages, userAgent: "" });
  return realSeams.device().region;
};

describe("seams", () => {
  // Bug: a region is guessed from the language, or a three-digit region is sent.
  it('device: "ru-UA" gives UA, "en" gives "", "es-419" gives "", "zh-Hans-CN" gives CN, "en-us" gives US', () => {
    expect(regionFor("ru-UA")).toBe("UA");
    expect(regionFor("en")).toBe("");
    expect(regionFor("es-419")).toBe("");
    expect(regionFor("zh-Hans-CN")).toBe("CN");
    expect(regionFor("en-us")).toBe("US");
    expect(regionFor("zh-yue-HK")).toBe("HK");
    expect(regionFor("en", ["en", "de-AT"])).toBe("AT");
  });

  // Bug: the platform or the model is read wrong, so the console groups phones wrongly.
  it("device reads the platform, the OS version and the model from the user agent", () => {
    vi.stubGlobal("navigator", {
      language: "ru",
      languages: [],
      deviceMemory: 4,
      userAgent: "Mozilla/5.0 (Linux; Android 14; SM-A266B Build/UP1A) AppleWebKit/537.36"
    });
    expect(realSeams.device()).toEqual({
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      locale: "ru",
      region: ""
    });
  });

  // Bug: a shallow-merged config loses every limit or seam the game did not set.
  it("settings fills what a game left out and clamps a limit above the protocol's", () => {
    const fake = fakeSeams();
    const filled = settings({
      ...configOf(fake),
      transport: { records: 1000, dev: "log" },
      seams: { fetch: fake.seams.fetch }
    });

    expect(filled.transport).toMatchObject({ records: 300, packetBytes: 48_000, dev: "log" });
    expect(filled.seams.fetch).toBe(fake.seams.fetch);
    expect(filled.seams.storage).toBe(realSeams.storage);
  });

  // Bug: a chaos kind does not fail the way the game's tests rely on.
  it("chaos fails each seam in its own way", async () => {
    expect(() => chaos("throws").now()).toThrow();
    expect(() => chaos("full").storage.set("queue", "[]")).toThrow();
    const jumps = chaos("jumps");
    expect(Math.abs(jumps.now() - jumps.now())).toBeGreaterThan(300 * 86_400_000);
    const stalled = await Promise.race([
      chaos("stalls").fetch("https://x.test", {
        method: "POST",
        signal: new AbortController().signal
      }),
      new Promise(resolve => setTimeout(() => resolve("stalled"), 10))
    ]);
    expect(stalled).toBe("stalled");
  });
});

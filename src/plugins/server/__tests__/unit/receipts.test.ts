import { afterEach, describe, expect, it, vi } from "vitest";
import { isWithinWindow } from "../../receipts/ledger";
import { readRequest } from "../../receipts/request";
import { within } from "../../receipts/wait";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const good = { store: "apple", product: "crystals.small", proof: "eyJ" };

afterEach(() => {
  vi.useRealTimers();
});

describe("receipts: the 30 days", () => {
  const now = Date.UTC(2026, 11, 5, 0, 0, 1);

  // Catches a window counted in hours instead of UTC days, which would refuse a purchase of
  // 30 days back made late in its day while the row of that day is still kept.
  it("accepts every moment of the day 30 days back and refuses every moment of the day before", () => {
    expect(isWithinWindow(Date.UTC(2026, 10, 5, 0, 0, 0), now)).toBe(true);
    expect(isWithinWindow(Date.UTC(2026, 10, 5, 23, 59, 59), now)).toBe(true);
    expect(isWithinWindow(Date.UTC(2026, 10, 4, 23, 59, 59), now)).toBe(false);
  });

  // Catches a store answer without a usable date being recorded: a row with no day could never be
  // deleted by its term.
  it("refuses a date that is not a number", () => {
    expect(isWithinWindow(Number.NaN, now)).toBe(false);
    expect(isWithinWindow(Number.POSITIVE_INFINITY, now)).toBe(false);
  });
});

describe("receipts: the request body", () => {
  it("reads store, product and proof", () => {
    expect(readRequest(bytes(good))).toEqual(good);
    expect(readRequest(bytes({ ...good, store: "google" }))?.store).toBe("google");
  });

  // Catches a body that reaches the store or the table with a shape the contract does not allow,
  // and one that throws on the first byte that is not JSON.
  it.each([
    ["not JSON", new TextEncoder().encode("{")],
    ["a list", bytes([good])],
    ["null", new TextEncoder().encode("null")],
    ["a store that is neither", bytes({ ...good, store: "steam" })],
    ["a product with a space", bytes({ ...good, product: "crystals small" })],
    ["a product over 64 characters", bytes({ ...good, product: "p".repeat(65) })],
    ["an empty product", bytes({ ...good, product: "" })],
    ["no proof", bytes({ store: "apple", product: "crystals.small" })],
    ["an empty proof", bytes({ ...good, proof: "" })],
    ["a proof that is not a string", bytes({ ...good, proof: 7 })]
  ])("refuses %s", (_name, body) => {
    expect(readRequest(body)).toBeUndefined();
  });

  it("takes a product of exactly 64 characters", () => {
    expect(readRequest(bytes({ ...good, product: "p".repeat(64) }))?.product).toHaveLength(64);
  });
});

describe("receipts: the wait on a store", () => {
  // Catches a hung store holding the answer open: past `ms` the wait gives up, and the late answer
  // of the store changes nothing.
  it("gives up on a store that does not answer in time", async () => {
    vi.useFakeTimers();
    const hung = new Promise<string>(() => {});
    const waited = within(hung, 5000);
    await vi.advanceTimersByTimeAsync(4999);
    let settled = false;
    void waited.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waited).toBeUndefined();
  });

  // Catches a rejection that escapes (the handler would throw) and a timer left running after the
  // store has answered.
  it("gives the answer of a store that is in time, and undefined for one that rejects", async () => {
    vi.useFakeTimers();
    expect(await within(Promise.resolve("valid"), 5000)).toBe("valid");
    expect(await within(Promise.reject(new Error("down")), 5000)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

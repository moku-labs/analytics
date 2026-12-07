import { describe, expect, it } from "vitest";
import { dayOf, daysBetween, monthOf, monthsBetween } from "../../calendar";

describe("game calendar", () => {
  // Catches a clock seam that answers junk (NaN, an out of range number) making `toISOString`
  // throw a RangeError inside a record call: the game must get "" and carry on.
  it("a moment the calendar cannot show is an empty day and an empty month, never a throw", () => {
    expect(dayOf(Number.NaN)).toBe("");
    expect(monthOf(Number.NaN)).toBe("");
    expect(dayOf(Number.POSITIVE_INFINITY)).toBe("");
    expect(dayOf(8.64e15 + 1)).toBe("");
    expect(dayOf(Date.UTC(2026, 11, 5, 23, 59))).toBe("2026-12-05");
    expect(monthOf(Date.UTC(2026, 11, 5, 23, 59))).toBe("2026-12");
  });

  // Catches a month difference that turns a text that is not a month into a number (an empty day
  // read as month 0, so a player looks 24 000 months old), and a year boundary off by one.
  it("monthsBetween counts across a year end, and is NaN when either side is not a month", () => {
    expect(monthsBetween("2025-11", "2026-12")).toBe(13);
    expect(monthsBetween("2026-12", "2026-12")).toBe(0);
    expect(monthsBetween("2026-12", "2026-01")).toBe(-11);
    for (const [from, to] of [
      ["", "2026-12"],
      ["2026-12", ""],
      ["2026-12-05", "2026-12"],
      ["2026-1", "2026-12"]
    ] as const) {
      expect(monthsBetween(from, to), `${from} to ${to}`).toBeNaN();
    }
  });

  // Catches a day difference that rounds half a day wrongly or reads an empty day as a number.
  it("daysBetween is whole days, and NaN for text that is not a day", () => {
    expect(daysBetween("2026-12-01", "2026-12-05")).toBe(4);
    expect(daysBetween("2026-12-05", "2026-12-01")).toBe(-4);
    expect(daysBetween("", "2026-12-05")).toBeNaN();
  });
});

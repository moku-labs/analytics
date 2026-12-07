import { describe, expect, it } from "vitest";
import { addMonths } from "../../calendar";

describe("calendar edges", () => {
  // Catches a month moved from a text with no month part ("2026" from a half-written row): the
  // month falls back to January instead of the arithmetic reading `undefined - 1` as NaN and
  // throwing a RangeError out of the retention run.
  it("addMonths of a year with no month part counts from January", () => {
    expect(addMonths("2026", 0)).toBe("2026-01");
    expect(addMonths("2026", 13)).toBe("2027-02");
    expect(addMonths("2026", -1)).toBe("2025-12");
  });
});

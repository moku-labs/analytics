/* oxlint-disable unicorn/no-null -- the empty columns of a `days` row are SQL NULL */
// What an answer says of the days its detail lacks (`detailOf`).
import { describe, expect, it } from "vitest";
import { type DayState, detailOf } from "../../read/days";

/** One `days` row with the state of its detail. */
function dayRow(day: string, detail: string): DayState {
  return { day, detail, estimated: 0, players: null, scale: null, dist: null };
}

describe("detailOf", () => {
  // Catches a missed day the answer keeps quiet about (its hole would be read as "nobody"), a night
  // that has not run yet called missed, and a folded or full day named as missed.
  it("names a day of detail none before through as missing, and neither the day after through nor today", () => {
    const days = [
      dayRow("2026-12-01", "none"),
      dayRow("2026-12-02", "folded"),
      dayRow("2026-12-03", "full"),
      dayRow("2026-12-04", "none"),
      dayRow("2026-12-05", "none")
    ];
    expect(detailOf(days, "2026-12-03")).toEqual({
      through: "2026-12-03",
      folded: ["2026-12-02"],
      missing: ["2026-12-01"]
    });
  });
});

import { describe, expect, it } from "vitest";
import { addDays, addMonths, dayFraction, dayOf, isoWeek } from "../../calendar";

describe("calendar", () => {
  it("isoWeek puts the days around a new year into the week that holds their Thursday", () => {
    expect(isoWeek("2026-01-01")).toBe("2026-W01");
    expect(isoWeek("2025-12-29")).toBe("2026-W01");
    expect(isoWeek("2025-12-28")).toBe("2025-W52");
    expect(isoWeek("2027-01-03")).toBe("2026-W53");
    expect(isoWeek("2027-01-04")).toBe("2027-W01");
    expect(isoWeek("2026-12-05")).toBe("2026-W49");
  });

  it("days and months move across month and year ends", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonths("2026-12", -13)).toBe("2025-11");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
  });

  it("dayOf and dayFraction read the UTC day of a moment", () => {
    const evening = Date.UTC(2026, 11, 5, 18);
    expect(dayOf(evening)).toBe("2026-12-05");
    expect(dayFraction(evening)).toBe(0.75);
  });
});

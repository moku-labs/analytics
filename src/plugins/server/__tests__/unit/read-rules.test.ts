/* oxlint-disable unicorn/no-null -- a hidden `value: null` and `players: null` are the wire values under test */
import { describe, expect, it } from "vitest";
import { isHealthQuery, isMetricsQuery, isRange } from "../../read/input";
import { byKeysOf, mayCall, type ReadMethod, roleTable, shapeOf } from "../../read/roles";
import { isSmall, playersOf, suppress } from "../../suppress";
import type { Role } from "../../types";

const range = { from: "2026-12-01", to: "2026-12-05" };

describe("read rules", () => {
  it("roles: every row of the table both ways, and none may call nothing", () => {
    const roles: Role[] = ["admin", "dev", "read"];
    for (const [method, allowed] of Object.entries(roleTable)) {
      for (const role of roles) {
        expect(mayCall(role, method as ReadMethod), `${role} ${method}`).toBe(
          allowed.includes(role)
        );
      }
      expect(mayCall("none" as Role, method as ReadMethod)).toBe(false);
    }
    expect(mayCall("read", "metrics.query")).toBe(true);
    expect(mayCall("read", "records.search")).toBe(false);
    expect(mayCall("dev", "audit.list")).toBe(false);
  });

  it("suppress: 4 is hidden, 5 is shown, for sessions and for players", () => {
    expect(isSmall(4)).toBe(true);
    expect(isSmall(5)).toBe(false);
    expect(suppress(12, 4)).toEqual({ value: null, suppressed: true });
    expect(suppress(12, 5)).toBe(12);
    expect(playersOf(4, 4)).toEqual({ players: null, playersWhy: "few" });
    expect(playersOf(5, 5)).toEqual({ players: 5, playersWhy: null });
  });

  it("input: a by the metric does not have, a reversed range or a health pair in the wrong order is refused", () => {
    expect(isRange(range)).toBe(true);
    expect(isRange({ from: "2026-12-05", to: "2026-12-01" })).toBe(false);
    expect(isMetricsQuery({ project: "mm7k2", metric: "dist.load", range, by: ["version"] })).toBe(
      true
    );
    expect(isMetricsQuery({ project: "mm7k2", metric: "dist.load", range, by: ["currency"] })).toBe(
      false
    );
    expect(
      isMetricsQuery({ project: "mm7k2", metric: "economy.spend", range, window: "year" })
    ).toBe(false);
    expect(
      isMetricsQuery({
        project: "mm7k2",
        metric: "economy.spend",
        range,
        filters: { platform: "tv" }
      })
    ).toBe(false);
    expect(isHealthQuery({ project: "mm7k2", range, by: ["day", "version"] })).toBe(true);
    expect(isHealthQuery({ project: "mm7k2", range, by: ["version", "day"] })).toBe(false);
    expect(isHealthQuery({ project: "mm7k2", range, by: ["device"] })).toBe(true);
  });

  it("metric table: the group keys of a metric and its fallback", () => {
    expect(byKeysOf(shapeOf("economy.spend"))).toEqual([
      "day",
      "version",
      "platform",
      "country",
      "installWeek",
      "currency",
      "where"
    ]);
    expect(byKeysOf(shapeOf("progress.cohort"))).toEqual([
      "day",
      "installWeek",
      "track",
      "step",
      "event"
    ]);
    expect(shapeOf("game.N")).toMatchObject({ keys: ["k1", "k2"], players: true });
    expect(shapeOf("dropped.records").players).toBe(false);
  });

  // Catches `metrics.query` answering a player value for the split of the losses, which was never
  // counted (no players per cell for `dropped.*`), or the reason not readable as `k1`.
  it("the split of the losses has no player value", () => {
    expect(shapeOf("dropped.reason")).toMatchObject({ keys: ["k1", "k2"], players: false });
  });
});

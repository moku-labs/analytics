/* oxlint-disable unicorn/no-null -- `only: null` is the wire value of the control under test */
import { describe, expect, it } from "vitest";
import { allowance, controlOf, stepOf } from "../../budget/api";
import type { ProjectControl } from "../../types";
import { at, bench, packet, playerA, rows, rowsOf, send } from "./harness";

const open: ProjectControl = { collect: true, sample: 1, off: [] };
const evening = Date.UTC(2026, 11, 5, 21, 30);

describe("budget", () => {
  it("stepOf at 69, 70, 90 and 100 % and the control each step gives", () => {
    expect(stepOf(690, 1000, 0.5)).toBe("full");
    // At 70 %: late in the day the rest fits at 1 in 2; early in the day only 1 in 5 does.
    expect(stepOf(700, 1000, 0.99)).toBe("sample-2");
    expect(stepOf(700, 1000, 0.5)).toBe("sample-5");
    expect(stepOf(899, 1000, 0.99)).toBe("sample-5");
    expect(stepOf(900, 1000, 0.5)).toBe("errors-only");
    expect(stepOf(999, 1000, 0.5)).toBe("errors-only");
    expect(stepOf(1000, 1000, 0.5)).toBe("closed");
    const base = { collect: true, sample: 1, only: null, off: [], quietHours: 0 };
    expect(controlOf(open, "full", evening)).toEqual(base);
    expect(controlOf(open, "sample-2", evening)).toEqual({ ...base, sample: 2 });
    expect(controlOf(open, "sample-5", evening)).toEqual({ ...base, sample: 5 });
    expect(controlOf(open, "errors-only", evening)).toEqual({
      ...base,
      only: ["error", "session.end"]
    });
    expect(controlOf(open, "closed", evening)).toEqual({ ...base, quietHours: 3 });
  });

  it("controlOf keeps the project's own collect: false, off and a higher sample at every step", () => {
    const project: ProjectControl = { collect: false, sample: 10, off: ["log"] };
    for (const step of ["full", "sample-2", "sample-5", "errors-only", "closed"] as const) {
      expect(controlOf(project, step, evening)).toMatchObject({
        collect: false,
        sample: 10,
        off: ["log"]
      });
    }
  });

  it("allowance is the metric rows the day still allows, never below 0", () => {
    const limits = {
      quarantineRows: 10,
      metricsRows: 1000,
      receipts: 100,
      uniqueRows: 1,
      funnelRead: 1,
      playersRead: 1,
      forgetRead: 1
    };
    const day = {
      day: "2026-12-05",
      firstId: 1,
      metricsRows: 400,
      detail: "none" as const,
      raw: "2026-11-06",
      estimated: false
    };
    expect(allowance(day, limits)).toBe(600);
    expect(allowance({ ...day, metricsRows: 1200 }, limits)).toBe(0);
  });

  it("closed answers 429 before any write", async () => {
    const test = await bench({ budget: 2 });
    at("2026-12-05T21:30:00Z");
    await send(test, packet("p-1", playerA));
    const second = await send(test, packet("p-2", playerA));
    expect(second.body.control).toMatchObject({ quietHours: 3 });
    let answer = { status: 0, body: {} as Record<string, unknown> };
    const written = await rowsOf(test, async () => {
      answer = await send(test, packet("p-3", playerA));
    });
    expect({ status: answer.status, written }).toEqual({ status: 429, written: 0 });
    expect(answer.body).toEqual({
      control: { collect: true, sample: 1, only: null, off: [], quietHours: 3 }
    });
    // A new isolate knows nothing of the day: its read of step 5 comes before any write.
    const cold = test.newApp();
    const coldWritten = await rowsOf(test, async () => {
      answer = await send(test, packet("p-4", playerA), { app: cold });
    });
    expect({ status: answer.status, written: coldWritten }).toEqual({ status: 429, written: 0 });
    expect(await rows(test.game, "SELECT packet FROM packets ORDER BY id")).toEqual([
      { packet: "p-1" },
      { packet: "p-2" }
    ]);
  });

  it("the steps reach the game's control as the day's packets grow", async () => {
    const test = await bench({ budget: 10 });
    at("2026-12-05T23:00:00Z");
    const steps: unknown[] = [];
    for (let index = 1; index <= 9; index += 1) {
      const answer = await send(test, packet(`p-${index}`, playerA));
      const control = answer.body.control as { sample: number; only: string[] | null };
      steps.push([control.sample, control.only]);
    }
    expect(steps).toEqual([
      [1, null],
      [1, null],
      [1, null],
      [1, null],
      [1, null],
      [1, null],
      [2, null],
      [2, null],
      [1, ["error", "session.end"]]
    ]);
  });
});

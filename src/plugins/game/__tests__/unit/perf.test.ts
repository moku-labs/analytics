import { describe, expect, it } from "vitest";
import { started } from "../fixtures/scope";

describe("perf", () => {
  // Bug: the slow-frame line moves by one step, or the slow screen is reported below 10 %.
  it("perf: a frame over 33.4 ms is slow and a screen over 10 % is reported", () => {
    const { kit, state } = started();
    const frames = (screen: string, deltas: number[]) => {
      kit.perf.screen(screen);
      for (const delta of deltas) kit.perf.frame({ delta });
    };

    frames("home", [33.4, ...Array.from({ length: 9 }, () => 16)]);
    frames("board", [33.5, ...Array.from({ length: 8 }, () => 16)]);
    frames("shop", [40, ...Array.from({ length: 9 }, () => 16)]);
    kit.perf.summary();

    const summary = state.records.buffer.find(record => record.name === "perf.summary");
    expect(summary?.a.slowShare).toBeCloseTo(2 / 29, 3);
    expect(summary?.a.fps).toBeGreaterThan(0);
    const slow = state.records.buffer.filter(record => record.name === "perf.slow-screen");
    expect(slow).toHaveLength(1);
    expect(slow[0]?.a).toMatchObject({ screen: "board" });
    expect(slow[0]?.a.slowShare).toBeCloseTo(1 / 9, 3);
  });

  // Bug: a session with no frame sends a summary of zeros, or a summary counts twice.
  it("a summary with no frames records nothing and a summary starts the counts again", () => {
    const { kit, state } = started();
    kit.perf.summary();
    expect(state.records.buffer.some(record => record.name === "perf.summary")).toBe(false);

    kit.perf.screen("home");
    kit.perf.frame({ delta: 20 });
    kit.perf.summary();
    kit.perf.summary();
    expect(state.records.buffer.filter(record => record.name === "perf.summary")).toHaveLength(1);
  });
});

// A configured project with no row is remembered for `projectCacheMs` (delta S1.3): the miss costs
// one batch, a row made meanwhile is seen once the 60 s are over, and a D1 failure is no miss.
import { afterEach, describe, expect, it, vi } from "vitest";
import { tracked } from "./calls-bench";
import { at, bench, project } from "./harness";

afterEach(() => {
  vi.useRealTimers();
});

describe("projects: a remembered miss", { timeout: 60_000 }, () => {
  // Catches a miss that is not cached (one shared read every request) or cached for ever.
  it("projects: a configured project with no row costs one batch for many requests inside 60 s, and is found after 60 s once the row exists", async () => {
    const test = await bench();
    const hide = (from: string, to: string) =>
      test.shared.prepare("UPDATE projects SET project = ? WHERE project = ?").bind(to, from).run();
    await hide(project, "hidden");
    at("2026-12-05T03:00:00Z");
    const { env, log } = tracked(test.env);
    for (let index = 0; index < 5; index += 1) {
      const report = await test.app.analytics.rollup.hourly(env as never);
      expect(report.games).toEqual([{ project, packets: 0, rows: 0, note: "unknown" }]);
    }
    expect(log.calls).toBe(1);

    // The row exists again; inside the 60 s the miss still answers.
    await hide("hidden", project);
    at("2026-12-05T03:00:30Z");
    const inside = await test.app.analytics.rollup.hourly(env as never);
    expect(inside.games[0]?.note).toBe("unknown");
    at("2026-12-05T03:01:01Z");
    const after = await test.app.analytics.rollup.hourly(env as never);
    expect(after.games[0]?.note).toBe("");
  });

  // Catches an outage remembered as a miss: the project would be hidden for 60 s after D1 is back.
  it("projects: a D1 failure is not remembered as a miss", async () => {
    const test = await bench();
    at("2026-12-05T03:00:00Z");
    test.tally.fail = true;
    const failed = await test.app.analytics.rollup.hourly(test.env);
    expect(failed.games[0]?.note).not.toBe("");
    expect(failed.games[0]?.note).not.toBe("unknown");
    test.tally.fail = false;
    const back = await test.app.analytics.rollup.hourly(test.env);
    expect(back.games[0]?.note).toBe("");
  });
});

// The reserves of the scheduled runs against the calls the code really makes (delta S1 tests,
// "bounds"): a quiet night of one game and one retention run, each counted by a proxy on D1 and R2
// that is independent of the plugin's own accounting.
import { afterEach, describe, expect, it, vi } from "vitest";
import { nightCalls, retentionCalls } from "../../bounds";
import { tracked } from "./calls-bench";
import { at, bench, project } from "./harness";
import { load } from "./rollup-bench";

const admin = { id: "admin@example.com", role: "admin" as const };

afterEach(() => {
  vi.useRealTimers();
});

describe("bounds: the reserves of the scheduled runs", () => {
  // Catches `nightCalls` drifting from the code: a night that makes more calls than its reserve
  // would pass `subrequests` with the reserve still "left".
  it("bounds: nightCalls equals the calls a quiet night of one game really makes (counted by the proxy)", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);

    // A fresh isolate: the project lookup reads, as on a cron's first call.
    at("2026-12-05T03:23:00Z");
    const { env, log } = tracked(test.env);
    const report = await test.newApp().analytics.rollup.daily(env as never);
    expect(report).toMatchObject({ left: 0, games: [{ project, note: "" }] });
    expect(log.calls).toBe(nightCalls);
  });

  // Catches `retentionCalls` drifting from the code: retention past its reserve would eat the
  // markers' calls, or pass `subrequests`.
  it("bounds: retentionCalls equals the calls one retention run really makes at most (counted by the proxy)", async () => {
    const test = await bench();
    await load(test.game, "day");
    // A receipt past its 30 days: the night deletes it, so the `deletes.rows` counter is written.
    await test.game
      .prepare(
        "INSERT INTO receipts (purchase, store, product, verdict, day) VALUES ('old', 'apple', 'gems', 'valid', '2026-10-01')"
      )
      .run();
    at("2026-12-05T03:23:00Z");
    const { env, log } = tracked(test.env);
    const app = test.newApp();
    const answer = await app.analytics.read.projects.run(env as never, admin, {
      project,
      kinds: ["retention"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true, kind: "retention" } });
    // The request: the guard's lookup (retention's own lookup then hits the cache), retention,
    // and the audit row. The lookup plus retention is what one scheduled retention run makes.
    expect(log.calls - 1).toBe(retentionCalls);
    // The plugin's own count agrees with the proxy.
    expect(answer.ok && answer.value.calls).toBe(log.calls);
  });
});

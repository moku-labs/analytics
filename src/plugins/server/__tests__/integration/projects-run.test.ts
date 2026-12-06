// `projects.run` (delta S1.4 and the owner's answer 1): an admin runs named kinds of scheduled
// work for one game in the request, past the scheduled shares of the day, under the request's own
// calls and wall time; the answer says whether to call again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { counterOf, forget, heldOf, nothing, setCounter, sweepBench } from "./forget-kit";
import { at, bench, nightsDone, playerA, project } from "./harness";
import { auditRows, readHttp } from "./read-bench";
import { load, single, table } from "./rollup-bench";

const admin = { id: "admin@example.com", role: "admin" as const };
const yesterday = "2026-12-04";
const today = "2026-12-05";

afterEach(() => {
  vi.useRealTimers();
});

describe("projects.run", { timeout: 60_000 }, () => {
  // Catches a wrong role, a missing audit row, or a run that reaches another game.
  it("projects.run: each kind runs only the named game, answers done, writes one audit row; a non-admin gets 403; a bad kind 400", async () => {
    const test = await bench({ extraProjects: ["other"] });
    await load(test.game, "day");
    at("2026-12-05T03:23:00Z");
    const route = `/v1/read/projects/${project}/run`;
    for (const kind of ["hourly", "daily", "retention", "forget"] as const) {
      const answer = await readHttp(test, "admin", route, { kinds: [kind] });
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ done: true, kind });
    }
    // Only the named game's night reached the shared `budget_days`.
    expect(await table(test.shared, "SELECT project FROM budget_days")).toEqual([[project]]);

    const forbidden = await readHttp(test, "dev", route, { kinds: ["hourly"] });
    const badKind = await readHttp(test, "admin", route, { kinds: ["weekly"] });
    const noKinds = await readHttp(test, "admin", route, { kinds: [] });
    expect([forbidden.status, badKind.status, noKinds.status]).toEqual([403, 400, 400]);

    const rows = await auditRows(test.shared);
    const audit = rows.filter(row => row.method === "projects.run");
    expect(audit.map(row => [row.role, row.project, row.detail])).toEqual([
      ["admin", project, { kinds: ["hourly"], done: true }],
      ["admin", project, { kinds: ["daily"], done: true }],
      ["admin", project, { kinds: ["retention"], done: true }],
      ["admin", project, { kinds: ["forget"], done: true }],
      ["dev", project, { error: "forbidden" }],
      ["admin", project, { error: "bad-input" }],
      ["admin", project, { error: "bad-input" }]
    ]);
  });

  // Catches a hand run held by the scheduled tenth, or one that hides its rows from the day's count.
  it("projects.run retention: deletes past the day's tenth, and deletes.rows grows by what it deleted", async () => {
    const test = await bench({ budget: 20 });
    await setCounter(test.game, today, "deletes.rows", 100);
    await test.game
      .prepare(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5) INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) SELECT 'old-player-' || i, '2025-06-01', '2025-W23', '1.0.0', 'android', '', '2024-01' FROM n"
      )
      .run();
    at("2026-12-05T03:23:00Z");
    const players = () => single(test.game, "SELECT COUNT(*) FROM players");

    // The scheduled run keeps them: the day's tenth (2 rows) is used up.
    await test.app.analytics.rollup.daily(test.env);
    expect(await players()).toBe(5);
    const before = await counterOf(test.game, today, "deletes.rows");

    const answer = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true, kind: "retention" } });
    expect(await players()).toBe(0);
    expect(await counterOf(test.game, today, "deletes.rows")).toBeGreaterThanOrEqual(
      before + 5 + 1
    );
  });

  // Catches a hand retention that writes the `retention` marker (Precision 3): the scheduled run
  // would then take the night as retained and skip it.
  it("projects.run retention leaves no retention marker", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:23:00Z");
    const answer = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true, kind: "retention" } });
    expect(await single(test.game, "SELECT COUNT(*) FROM runs WHERE kind = 'retention'")).toBe(1);
    expect(await single(test.game, "SELECT value FROM cursors WHERE name = 'retention'")).toBe(
      undefined
    );
  });

  // Catches a hand forget held by the day's rows or reads, or one that hides what it read.
  it("projects.run forget: runs with the day's rows and reads used up, and deletes.read grows", async () => {
    const test = await sweepBench();
    await setCounter(test.game, today, "deletes.rows", 2000);
    await setCounter(test.game, today, "deletes.read", 1_000_000);
    await forget(test, playerA);
    const held = await test.app.analytics.forget.run(test.env);
    expect(held.games).toMatchObject([{ packets: 0, note: "allowance" }]);

    const answer = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["forget"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true, kind: "forget" } });
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await counterOf(test.game, today, "deletes.read")).toBeGreaterThan(1_000_000);
  });

  // Catches a hand run that counts a day twice.
  it("projects.run daily on a day whose two markers are set answers done: true and writes nothing", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    await nightsDone(test.game, yesterday);
    at("2026-12-05T03:23:00Z");
    const snapshot = async () => [
      await table(
        test.game,
        "SELECT * FROM metrics ORDER BY day, metric, version, platform, k1, k2"
      ),
      await table(test.game, "SELECT * FROM days ORDER BY day"),
      await table(test.game, "SELECT * FROM cursors ORDER BY name"),
      await table(test.game, "SELECT * FROM runs ORDER BY id"),
      await table(test.shared, "SELECT * FROM budget_days")
    ];
    const before = await snapshot();
    const answer = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["daily"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true, kind: "daily", rows: 0 } });
    expect(await snapshot()).toEqual(before);
  });

  // Catches a caller that cannot finish a large job: the answer must say "call again" and why.
  it('projects.run: done: false with the note "calls", and a repeat call finishes', async () => {
    // 24 calls hold a night and an hourly run, not the retention after them.
    const test = await bench({ subrequests: 24 });
    await load(test.game, "day");
    at("2026-12-05T03:23:00Z");
    const input = { project, kinds: ["daily", "hourly", "forget", "retention"] as const };
    const call = () =>
      test.app.analytics.read.projects.run(test.env, admin, { ...input, kinds: [...input.kinds] });
    const first = await call();
    expect(first).toMatchObject({ ok: true, value: { done: false, note: "calls" } });
    expect(first.ok && first.value.calls).toBeLessThanOrEqual(24);
    let last = first;
    for (let tries = 0; tries < 5 && !(last.ok && last.value.done); tries += 1) last = await call();
    expect(last).toMatchObject({ ok: true, value: { done: true, kind: "retention" } });
    expect(await single(test.game, "SELECT value FROM cursors WHERE name = 'night'")).toBe(
      yesterday
    );
  });
});

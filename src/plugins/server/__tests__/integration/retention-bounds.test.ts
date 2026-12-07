// Nightly retention is bounded (delta S1.1): the packet cut in its own batch, every delete by term
// at most `playerCallIds` rows, the audit rows of the shared database too, and `more` when a bound
// left rows behind.
import { afterEach, describe, expect, it, vi } from "vitest";
import { playerCallIds } from "../../store";
import { at, bench, project } from "./harness";
import { breakOn, counted, load, single, table } from "./rollup-bench";

const admin = { id: "admin@example.com", role: "admin" as const };

/** Old rows of a table past its term, one more than a statement deletes. */
async function overBound(database: D1Database, sql: string): Promise<void> {
  await database
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${playerCallIds + 1}) ${sql}`
    )
    .run();
}

/** The old counters left. */
async function oldCounters(game: D1Database): Promise<number> {
  return Number(await single(game, "SELECT COUNT(*) FROM counters WHERE day = '2026-01-01'"));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("retention: bounds", { timeout: 60_000 }, () => {
  // Catches the cut sharing a batch with the terms again: a failing terms batch would undo the cut.
  it("retention: a failing terms batch leaves the packets cut and answers more: true", async () => {
    // Room for one retention run: the hand run then reports the `more` it got.
    const test = await bench({ retention: { hotDays: 1 }, subrequests: 11 });
    await load(test.game, "day");
    await test.game
      .prepare("INSERT INTO counters (day, name, value) VALUES ('2026-01-01', 'old', 1)")
      .run();
    at("2026-12-05T03:23:00Z");
    const packetsSql =
      "SELECT COUNT(*) FROM packets WHERE id < (SELECT first_id FROM days WHERE day = '2026-12-05')";
    expect(Number(await single(test.game, packetsSql))).toBeGreaterThan(0);
    const env = { ...test.env, DB_GAME: breakOn(counted(test), /DELETE FROM quarantine/) };
    const answer = await test.app.analytics.read.projects.run(env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: false, kind: "retention" } });
    expect(await single(test.game, packetsSql)).toBe(0);
    expect(await single(test.game, "SELECT COUNT(*) FROM runs WHERE kind = 'retention'")).toBe(1);
    expect(await oldCounters(test.game)).toBe(1);
    test.app.log.expect().toHaveEvent("analytics:retention-failed");
  });

  // Catches a term delete without its bound (one statement past 50 000 rows), or a rest that is
  // never deleted.
  it("retention: a term with more rows than the bound deletes exactly the bound and says more, the next run deletes the rest", async () => {
    const test = await bench({ subrequests: 11 });
    await overBound(
      test.game,
      "INSERT INTO counters (day, name, value) SELECT '2026-01-01', 'c' || i, 1 FROM n"
    );
    at("2026-12-05T03:23:00Z");
    const first = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(first).toMatchObject({ ok: true, value: { done: false, note: "calls" } });
    expect(await oldCounters(test.game)).toBe(1);
    const second = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(second).toMatchObject({ ok: true, value: { done: true } });
    expect(await oldCounters(test.game)).toBe(0);
  });

  // Catches a term cut in the wrong format: `funnel_players.week` is an ISO week, and a cut bound
  // to the month (`"2025-11"`) keeps every week of the boundary year ('W' sorts after '1'). Also a
  // term delete of a metric or issue table that takes a row inside the term, or none past it.
  it("retention: the terms of funnel_players, metrics_detail, metric_players and issue_days delete the rows past months and keep the rows inside", async () => {
    // `months` 13 on 2026-12-05: the first month kept is 2025-11, its first ISO week 2025-W44.
    const test = await bench();
    await test.game.batch([
      ...["2025-W05", "2025-W50"].map(week =>
        test.game
          .prepare(
            "INSERT INTO funnel_players (week, track, step, players, behind, estimated) VALUES (?, 'main', 'intro:start', 1, 1, 0)"
          )
          .bind(week)
      ),
      ...["2025-10-31", "2025-11-01"].flatMap(day => [
        test.game
          .prepare(
            "INSERT INTO metrics_detail (day, metric, version, platform, country, install_week, k1, k2, count, sum, sessions) VALUES (?, 'sessions.count', '1.0.0', 'android', 'UA', '2025-W40', '', '', 1, 1, 1)"
          )
          .bind(day),
        test.game
          .prepare(
            "INSERT INTO metric_players (day, metric, version, platform, k1, k2, players, behind) VALUES (?, 'sessions.count', '1.0.0', 'android', '', '', 1, 1)"
          )
          .bind(day),
        test.game
          .prepare(
            "INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (1, ?, '1.0.0', 'android', 'SM-A266B', 'board', 1)"
          )
          .bind(day)
      ])
    ]);
    at("2026-12-05T03:23:00Z");
    const answer = await test.app.analytics.read.projects.run(test.env, admin, {
      project,
      kinds: ["retention"]
    });
    expect(answer).toMatchObject({ ok: true, value: { done: true } });
    expect(await table(test.game, "SELECT week FROM funnel_players")).toEqual([["2025-W50"]]);
    for (const name of ["metrics_detail", "metric_players", "issue_days"]) {
      expect(await table(test.game, `SELECT day FROM ${name}`)).toEqual([["2025-11-01"]]);
    }
  });

  // Catches an unbounded audit delete on the shared database.
  it("retention: pruneAudit deletes at most the bound", async () => {
    const test = await bench();
    await overBound(
      test.shared,
      `INSERT INTO audit (at, actor, role, method, project, detail) SELECT 0, 'a', 'admin', 'projects.get', '${project}', '{}' FROM n`
    );
    at("2026-12-05T03:23:00Z");
    const oldAudit = () => single(test.shared, "SELECT COUNT(*) FROM audit WHERE at = 0");
    await test.app.analytics.rollup.daily(test.env);
    expect(await oldAudit()).toBe(1);
    at("2026-12-06T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await oldAudit()).toBe(0);
  });
});

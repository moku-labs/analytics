// `forget.run` and the bounds of a deletion asked by a game (delta spec A3, A4, E): the stops of an
// invocation (20 s, 50 D1 calls, the allowances, a failed step), the `runs` row, the rotation over
// the games and the three counters of the day.
import { describe, expect, it, vi } from "vitest";
import { crons } from "../../endpoints";
import {
  counterOf,
  cursorOf,
  forget,
  heldOf,
  holds,
  nothing,
  projectRowOf,
  setCounter,
  step,
  sweepBench,
  wrapGame
} from "./forget-kit";
import { at, type Bench, bench, packet, playerA, project, rows, send } from "./harness";
import { readHttp } from "./read-bench";

const today = "2026-12-05";

/** Advances the faked clock by `ms` before every batch of the game binding. */
function slowGame(test: Bench, ms: number): void {
  test.env.DB_GAME = wrapGame(test.env.DB_GAME as D1Database, async () => {
    vi.setSystemTime(Date.now() + ms);
  });
}

/** The `runs` rows of kind forget, the note parsed. */
async function forgetRuns(test: Bench) {
  const found = await rows<{ rows: number; note: string }>(
    test.game,
    "SELECT rows, note FROM runs WHERE kind = 'forget' ORDER BY id"
  );
  return found.map(run => ({ rows: run.rows, note: JSON.parse(run.note) }));
}

/** Counts every D1 call of the bench's two bindings. */
function countCalls(test: Bench): { calls: () => number } {
  let calls = 0;
  const wrap = (bound: D1PreparedStatement): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrap(bound.bind(...values)),
      run: () => {
        calls += 1;
        return bound.run();
      },
      all: () => {
        calls += 1;
        return bound.all();
      },
      first: (column?: string) => {
        calls += 1;
        return column === undefined ? bound.first() : bound.first(column);
      },
      raw: () => bound.raw(),
      inner: bound
    }) as unknown as D1PreparedStatement;
  for (const name of ["DB_GAME", "DB_SHARED"] as const) {
    const inner = test.env[name] as D1Database;
    const counted = {
      prepare: (sql: string) => wrap(inner.prepare(sql)),
      batch: (statements: D1PreparedStatement[]) => {
        calls += 1;
        return inner.batch(
          statements.map(
            statement => (statement as unknown as { inner: D1PreparedStatement }).inner
          )
        );
      },
      exec: (sql: string) => inner.exec(sql)
    };
    test.env[name] = counted as unknown as D1Database;
  }
  return { calls: () => calls };
}

describe("forget: the run", { timeout: 60_000 }, () => {
  // Catches a step that counts its read batch but not the reads of the ending batch.
  it("forget: the reads of an ending batch are added to deletes.read", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    for (let index = 0; index < 20; index += 1) {
      const cursor = await cursorOf(test.game);
      if (cursor?.state === "ending") break;
      await step(test);
    }
    const before = await counterOf(test.game, today, "deletes.read");
    const tally = test.tally.read;
    const ending = await step(test);
    const after = await counterOf(test.game, today, "deletes.read");
    const added = after - before;
    expect(ending.kind).toBe("work");
    expect(added).toBe(ending.read);
    // Everything the step's three calls read is in the counter (measured: the upsert of the
    // counters itself reads 0 rows).
    expect(test.tally.read - tally - added).toBe(0);
  });

  // Catches a `runs` row for a run that did nothing (an idle game would pay a row every 5
  // minutes), a row without its numbers, and `left` that does not count the games not reached.
  it("forget: a run that deleted nothing writes no runs row, and one that did writes rows deleted and requests left in it; RunReport.left counts the projects not reached", async () => {
    const test = await sweepBench({ extraProjects: ["zz9zz"] });
    const idle = await test.app.analytics.forget.run(test.env);
    expect(idle).toMatchObject({ kind: "forget", left: 0 });
    expect(idle.games).toHaveLength(2);
    expect(await forgetRuns(test)).toEqual([]);
    await forget(test, playerA);
    await test.game
      .prepare(
        "INSERT INTO forget (player, day, pass) VALUES ('Old0000000000000000000', '2026-11-20', 0)"
      )
      .run();
    const done = await test.app.analytics.forget.run(test.env);
    const deleted = done.games.find(game => game.packets > 0);
    expect(deleted).toMatchObject({ packets: 3 });
    // Rows deleted: 3 packets, 1 quarantine row, 3 player_days rows, 1 pair, 3 player_calendar
    // rows and 2 forget rows.
    expect(await forgetRuns(test)).toEqual([{ rows: 13, note: { requestsLeft: 0, overdue: 0 } }]);
    await forget(test, "Bb".padEnd(22, "x"));
    await send(test, packet("p-x-1", "Bb".padEnd(22, "x")));
    await forget(test, "Bb".padEnd(22, "x"));
    // A slow database: the first game works past 20 s and the other is not reached.
    slowGame(test, 4000);
    const slow = await test.newApp().analytics.forget.run(test.env);
    expect(slow.games).toHaveLength(1);
    expect(slow.left).toBe(1);
  });

  // Catches admin deletes held by the allowance of the sweep, or left out of its counter.
  it("forget: admin players.delete works with deletes.rows used up and adds its rows to it", async () => {
    const test = await sweepBench();
    await setCounter(test.game, today, "deletes.rows", 100_000);
    const answer = await readHttp(test, "admin", `/v1/read/projects/${project}/players/delete`, {
      id: playerA
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ deleted: { packets: 3, player: 1 }, more: false });
    // Measured: the batch's `meta.rows_written` (12, the 3 player_calendar rows included) and the
    // counter's own row.
    expect(await counterOf(test.game, today, "deletes.rows")).toBe(100_000 + 13);
  });

  // Catches a throw out of the run, or a half-done step.
  it("forget: a step whose batch fails ends that project's work for the invocation, changes nothing, and forget.run does not throw", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    const inner = test.env.DB_GAME as D1Database;
    test.env.DB_GAME = wrapGame(inner, async call => {
      if (holds(call, "UPDATE cursors SET value")) throw new Error("D1_ERROR: refused");
    });
    const report = await test.app.analytics.forget.run(test.env);
    expect(report.games).toEqual([{ project, packets: 0, rows: 0, note: "D1_ERROR: refused" }]);
    expect(await cursorOf(test.game)).toBeUndefined();
    expect(await rows(test.game, "SELECT pass FROM forget")).toEqual([{ pass: 0 }]);
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 3, days: 3 });
    test.env.DB_GAME = inner;
    await test.app.analytics.forget.run(test.env);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches two allowances where there is one: the nightly deletes and the steps must share the
  // tenth, each run reading the durable counter.
  it("forget: the nightly run and a forget run, as separate calls with fresh state, stay within one tenth of the budget together", async () => {
    const test = await sweepBench({ budget: 300 });
    const old = Array.from({ length: 15 }, (_, index) =>
      test.game
        .prepare(
          "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, '2025-01-05', '2025-W01', '1.0.0', 'web', 'UA', '2025-01')"
        )
        .bind(`old${index}`.padEnd(22, "x"))
    );
    await test.game.batch(old);
    at("2026-12-05T10:30:00Z");
    await forget(test, playerA);
    await test.newApp().analytics.rollup.daily(test.env);
    const nightly = await counterOf(test.game, today, "deletes.rows");
    expect(nightly).toBeLessThan(30);
    const run = await test.newApp().analytics.forget.run(test.env);
    expect(run.games).toMatchObject([{ note: "allowance" }]);
    const total = await counterOf(test.game, today, "deletes.rows");
    expect(total).toBeGreaterThanOrEqual(30);
    // One step may overshoot by its own batch; the steps before it stayed under the tenth.
    expect(total - (run.games[0]?.rows ?? 0)).toBeLessThan(30);
    expect(await heldOf(test.game, playerA)).toMatchObject({ forget: 1 });
  });

  // Catches steps that ignore `deletes.rows`, or a stop that never ends.
  it("forget: past the day's delete rows the steps stop and the next day finishes it", async () => {
    const test = await sweepBench();
    await setCounter(test.game, today, "deletes.rows", 2000);
    await forget(test, playerA);
    const held = await test.app.analytics.forget.run(test.env);
    expect(held.games).toMatchObject([{ packets: 0, note: "allowance" }]);
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 3 });
    at("2026-12-06T00:05:00Z");
    await test.app.analytics.forget.run(test.env);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches an old request that also skips the read allowance (an account-wide limit).
  it("forget: past limits.forgetRead the steps stop, also for a request 7 days old, and the next day finishes it", async () => {
    const test = await sweepBench();
    const row = await projectRowOf(test);
    expect(row.limits.forgetRead).toBe(1_000_000);
    await setCounter(test.game, today, "deletes.read", 1_000_000);
    await setCounter(test.game, today, "deletes.rows", 2000);
    await forget(test, playerA);
    await test.game.prepare("UPDATE forget SET day = '2026-11-27'").run();
    const held = await test.app.analytics.forget.run(test.env);
    expect(held.games).toMatchObject([{ packets: 0, note: "allowance" }]);
    at("2026-12-06T00:05:00Z");
    await test.app.analytics.forget.run(test.env);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches a project row made before the field existed running with no read ceiling
  // (`head.read >= undefined` is false), N45.
  it("forget: a project without limits.forgetRead stops at 1 000 000 rows read a day", async () => {
    const test = await sweepBench();
    await test.shared
      .prepare("UPDATE projects SET limits = json_remove(limits, '$.forgetRead') WHERE project = ?")
      .bind(project)
      .run();
    const stored = await projectRowOf(test);
    expect(stored.limits).not.toHaveProperty("forgetRead");
    await setCounter(test.game, today, "deletes.read", 1_000_000);
    await forget(test, playerA);
    const held = await test.newApp().analytics.forget.run(test.env);
    expect(held.games).toMatchObject([{ packets: 0, note: "allowance" }]);
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 3 });
  });

  // Catches E not built: a request 7 days old would wait behind the row allowance.
  it("forget: a request 7 days old is finished though the day's delete rows are used up", async () => {
    const test = await sweepBench();
    await setCounter(test.game, today, "deletes.rows", 2000);
    await forget(test, playerA);
    await test.game.prepare("UPDATE forget SET day = '2026-11-29'").run();
    const six = await test.app.analytics.forget.run(test.env);
    expect(six.games).toMatchObject([{ note: "allowance" }]);
    await test.game.prepare("UPDATE forget SET day = '2026-11-28'").run();
    await test.app.analytics.forget.run(test.env);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches an invocation that goes past the subrequests of a Free worker, and a rotation that
  // always starts at the same game.
  it("forget: an invocation stops at 50 D1 calls and the next one starts at another project", async () => {
    // Player A on 21 days, one walking step each: more work than 50 calls hold.
    const test = await bench({ extraProjects: ["zz9zz"] });
    for (let day = 10; day <= 30; day += 1) {
      at(`2026-11-${day}T10:00:00Z`);
      await send(test, packet(`p-a-n${day}`, playerA));
    }
    at("2026-12-05T10:05:00Z");
    await forget(test, playerA);
    const counter = countCalls(test);
    const first = await test.app.analytics.forget.run(test.env);
    expect(counter.calls()).toBeLessThanOrEqual(50);
    expect(counter.calls()).toBeGreaterThan(45);
    expect(first.games).toHaveLength(1);
    expect(first.left).toBe(1);
    expect(first.games[0]?.note).toBe("calls");
    at("2026-12-05T10:10:00Z");
    const second = await test.app.analytics.forget.run(test.env);
    expect(second.games[0]?.project).not.toBe(first.games[0]?.project);
  });

  // Catches a run without a wall-clock stop (waitUntil ends at 30 s), and a runs row missing after
  // a run that deleted.
  it("forget: a run that works past 20 s stops, and a run that deleted something writes one runs row of kind forget", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    slowGame(test, 4000);
    const report = await test.app.analytics.forget.run(test.env);
    expect(report.games).toMatchObject([{ note: "time" }]);
    expect(report.games[0]?.packets).toBeGreaterThan(0);
    expect(await heldOf(test.game, playerA)).toMatchObject({ forget: 1 });
    expect(await forgetRuns(test)).toHaveLength(1);
  });

  // Catches a cron string with no endpoint behind it.
  it("forget: crons has the 5-minute entry and scheduledEndpoints answers it", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    const controller = { cron: crons[2], scheduledTime: Date.now(), noRetry: () => {} };
    await test.app.server.scheduled(controller, test.env, test.exec);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });
});

// A manual measurement, skipped by default: one deletion asked by a game for a player active on 30
// days, in a game database of 30 days × 14 000 packets (420 000 packet rows, 5 000 players, their
// 150 000 player_days rows, 5 000 players rows, 300 quarantine rows, 2 000 issue pairs), on local
// miniflare; then the CPU time of a `forget.run` that finds nothing. Run with
// `env FORGET_MEASURE=1 bunx vitest run --project integration src/plugins/server/__tests__/integration/forget-measure.test.ts`.
// The numbers are local miniflare numbers, not Cloudflare's; they are printed, not asserted.
import { describe, expect, it } from "vitest";
import type { StepOutcome } from "../../forget/step";
import { cursorOf, forget, step } from "./forget-kit";
import { at, type Bench, bench } from "./harness";

const perDay = 14_000;
const dayCount = 30;
const playerCount = 5000;
const target = "Target0000000000000000";
const second = "Second0000000000000000";

/** The id of generated player `n`: 22 characters. */
const idSql = (n: string) => `printf('P%021d', ${n})`;

/** Fills the game database of the bench with the generated month. */
async function fill(test: Bench): Promise<void> {
  const days = `WITH RECURSIVE d(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM d WHERE i < ${dayCount - 1})`;
  const dayOf = "date('2026-11-06', '+' || i || ' days')";
  await test.game
    .prepare(`${days} INSERT INTO days (day, first_id) SELECT ${dayOf}, i * ${perDay} + 1 FROM d`)
    .run();
  await test.game
    .prepare(
      `WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < ${dayCount * perDay})
       INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body)
       SELECT id, 'p-' || id, date('2026-11-06', '+' || ((id - 1) / ${perDay}) || ' days'), 0, '1-0-0', '1.0.3', 31, 'android', '14', 'en', 'UA',
         CASE WHEN id % ${perDay} = 7000 THEN '${target}' WHEN id % ${perDay} = 9000 THEN '${second}' ELSE ${idSql(`id % ${playerCount}`)} END,
         '2026-W45', 1, 's', 40, 0, '[["sessions.count","","",1,900]]', '', '{"records":[]}'
       FROM n`
    )
    .run();
  await test.game
    .prepare(
      `${days}, p(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM p WHERE n < ${playerCount - 1})
       INSERT INTO player_days (day, player, version, platform, country, sample)
       SELECT ${dayOf}, ${idSql("n")}, '1.0.3', 'android', 'UA', 1 FROM d, p
       UNION ALL SELECT ${dayOf}, '${target}', '1.0.3', 'android', 'UA', 1 FROM d
       UNION ALL SELECT ${dayOf}, '${second}', '1.0.3', 'android', 'UA', 1 FROM d`
    )
    .run();
  await test.game
    .prepare(
      `WITH RECURSIVE p(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM p WHERE n < ${playerCount - 1})
       INSERT INTO players (player, first_day, first_week, version, platform, country, last_month)
       SELECT ${idSql("n")}, '2026-11-06', '2026-W45', '1.0.3', 'android', 'UA', '2026-12' FROM p
       UNION ALL SELECT '${target}', '2026-11-06', '2026-W45', '1.0.3', 'android', 'UA', '2026-12'
       UNION ALL SELECT '${second}', '2026-11-06', '2026-W45', '1.0.3', 'android', 'UA', '2026-12'`
    )
    .run();
  await test.game
    .prepare(
      `WITH RECURSIVE q(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM q WHERE n < 299)
       INSERT INTO quarantine (day, received_at, reason, detail, schema, version, build, platform, size, body)
       SELECT '2026-12-04', 0, 'unknown-name', 'x', '1-0-0', '1.0.3', 31, 'android', 10,
         '{"player":{"id":"' || CASE WHEN n < 3 THEN '${target}' ELSE ${idSql("n")} END || '"}}' FROM q`
    )
    .run();
  await test.game
    .prepare(
      `WITH RECURSIVE q(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM q WHERE n < 1999)
       INSERT INTO issue_players (raw, player, month)
       SELECT 'r' || (n % 40), CASE WHEN n < 2 THEN '${target}' ELSE ${idSql("n")} END, '2026-12' FROM q`
    )
    .run();
}

/** The milliseconds and the rows of the tally around `work`. */
async function measured<T>(test: Bench, work: () => Promise<T>) {
  const written = test.tally.written;
  const read = test.tally.read;
  const started = performance.now();
  const value = await work();
  return {
    value,
    ms: Math.round(performance.now() - started),
    written: test.tally.written - written,
    read: test.tally.read - read
  };
}

/** The median of a list of numbers. */
function median(list: number[]): number {
  const sorted = list.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

describe("forget measurement (manual)", () => {
  it.skipIf(!process.env.FORGET_MEASURE)(
    "one forget of a player active on 30 days in a 420 000-packet database, and an idle run",
    { timeout: 600_000 },
    async () => {
      const test = await bench({ budget: 100_000 });
      await fill(test);
      at("2026-12-05T10:05:00Z");
      const request = await measured(test, () => forget(test, target));
      expect(request.value.body).toMatchObject({ taken: true });
      const kinds = new Map<string, { steps: number; written: number; read: number }>();
      const steps: (StepOutcome & { state: string })[] = [];
      const started = performance.now();
      for (;;) {
        const cursor = await cursorOf(test.game);
        const state = cursor?.state ?? "idle";
        const outcome = await step(test);
        if (outcome.kind !== "work") break;
        steps.push({ ...outcome, state });
        const kind = kinds.get(state) ?? { steps: 0, written: 0, read: 0 };
        kinds.set(state, {
          steps: kind.steps + 1,
          written: kind.written + outcome.written,
          read: kind.read + outcome.read
        });
      }
      const passMs = Math.round(performance.now() - started);
      const left = await test.game
        .prepare(
          "SELECT (SELECT COUNT(*) FROM packets WHERE player = ?1) AS packets, (SELECT COUNT(*) FROM player_days WHERE player = ?1) AS days"
        )
        .bind(target)
        .first();
      // The second 30-day player through the cron's own `forget.run`: how many runs one pass takes.
      await forget(test, second);
      const runs: { ms: number; written: number; read: number; note: string }[] = [];
      for (let index = 0; index < 10; index += 1) {
        const run = await measured(test, () => test.app.analytics.forget.run(test.env));
        const note = run.value.games[0]?.note ?? "";
        runs.push({ ms: run.ms, written: run.written, read: run.read, note });
        if (note === "") break;
      }
      const cpu: number[] = [];
      const idleRows: number[] = [];
      for (let index = 0; index < 51; index += 1) {
        const read = test.tally.read;
        const before = process.cpuUsage();
        await test.app.analytics.forget.run(test.env);
        const used = process.cpuUsage(before);
        cpu.push((used.user + used.system) / 1000);
        idleRows.push(test.tally.read - read);
      }
      // oxlint-disable-next-line no-console -- the measurement is read from the test's output
      console.log(
        JSON.stringify(
          {
            request,
            pass: { ms: passMs, steps: steps.length, kinds: Object.fromEntries(kinds), left },
            perStep: steps.map(({ state, written, read, deleted }) => [
              state,
              written,
              read,
              deleted
            ]),
            runs,
            idle: {
              cpuMsMedian: median(cpu),
              cpuMsMax: Math.max(...cpu),
              readMedian: median(idleRows)
            }
          },
          undefined,
          1
        )
      );
    }
  );
});

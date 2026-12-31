/* oxlint-disable unicorn/no-null -- `players: null` and a hidden `value: null` are the wire values under test */
import { describe, expect, it } from "vitest";
import { bucketOf, edgeOf } from "../../../../protocol";
import { dailyRun } from "../../rollup/daily";
import { project } from "./harness";
import { auditRows, hidden, keysOf, nobody, readBench, reader } from "./read-bench";
import { breakOn, counted, limitsOf } from "./rollup-bench";

// Every expected value below is counted by hand from the table at the top of
// `../fixtures/read/make.ts`: 2026-12-03 (2 packets, never counted at night, so its players and
// distributions read `allowance`), 2026-12-04 (9 packets of P1 to P8, counted by the night of
// 2026-12-05) and 2026-12-05 (today, 2 packets). The clock reads 2026-12-05T10:00Z.

const day4 = { from: "2026-12-04", to: "2026-12-04" };
const threeDays = { from: "2026-12-03", to: "2026-12-05" };

/** A game database that refuses every read, as D1 does past its daily limit. */
function refuse(): never {
  throw new Error("D1_ERROR: the daily limit of read rows is used up");
}

/** A bucket middle, equal up to the last bits of floating point. */
const near = (value: number) => expect.closeTo(value, 9);

/** The value of a read that must succeed. */
function answerOf<T>(
  result: { ok: true; value: T } | { ok: false; status: number; error: string }
): T {
  if (!result.ok) throw new Error(`refused ${result.status} ${result.error}`);
  return result.value;
}

// Each test fills a fresh local D1 and runs the hourly and the nightly rollup: about 3 s alone,
// more beside the other suites.
describe("read", { timeout: 30_000 }, () => {
  it("read: metrics.query, sessions.health, quality.summary answer the shapes of contract 03, 08, 09", async () => {
    const test = await readBench();
    const read = test.app.analytics.read;

    const spend = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: threeDays,
        by: ["currency", "where"]
      })
    );
    expect(keysOf(spend)).toEqual(["detail", "estimated", "ignored", "metric", "rows"]);
    // gold/shop: packets 3 to 10 of 2026-12-04 (8 sessions, 8 players, sum 8 x 10); gold/bank:
    // packets 3 and 4; 2026-12-03 and 2026-12-05 are two and one packet.
    expect(spend).toEqual({
      metric: "economy.spend",
      estimated: false,
      detail: { through: "2026-12-04", folded: [], missing: ["2026-12-03"] },
      ignored: [],
      rows: [
        {
          day: "2026-12-03",
          currency: "gold",
          where: "shop",
          count: hidden,
          sum: hidden,
          sessions: hidden,
          players: null,
          playersWhy: "allowance"
        },
        {
          day: "2026-12-04",
          currency: "gold",
          where: "bank",
          count: hidden,
          sum: hidden,
          sessions: hidden,
          players: null,
          playersWhy: "few"
        },
        {
          day: "2026-12-04",
          currency: "gold",
          where: "shop",
          count: 8,
          sum: 80,
          sessions: 8,
          players: 8,
          playersWhy: null
        },
        {
          day: "2026-12-05",
          currency: "gold",
          where: "shop",
          count: hidden,
          sum: hidden,
          sessions: hidden,
          players: null,
          playersWhy: "today"
        }
      ]
    });
    for (const row of spend.rows) {
      expect(keysOf(row)).toEqual([
        "count",
        "currency",
        "day",
        "players",
        "playersWhy",
        "sessions",
        "sum",
        "where"
      ]);
    }

    const health = answerOf(
      await read.sessions.health(test.env, reader, { project, range: day4, by: ["day", "version"] })
    );
    expect(keysOf(health)).toEqual(["detail", "estimated", "ignored", "rows"]);
    // 1.0.3 on 2026-12-04: ends of packets 3, 4, 8, 9 exited and 5 crashed; starts of 3, 4, 5, 8,
    // 9 and 11 (11 has no time, so the mean is 10 000 ms over the 5 starts that carry one, delta
    // R5); fps of the perf.summary of each: 60, 50, 40, 60, 60; P3 of 5 players
    // crashed. dist.load buckets 20, 22, 22, 23, 24: rank 3 in 22, rank 5 in 24; dist.length 12,
    // 13, 14, 15, 15: rank 3 in 14. 1.0.2 has 3 sessions and 3 players.
    const [v102, v103] = health.rows;
    expect(v102).toEqual({
      day: "2026-12-04",
      version: "1.0.2",
      sessions: hidden,
      players: null,
      playersWhy: "few"
    });
    expect(v103).toEqual({
      day: "2026-12-04",
      version: "1.0.3",
      sessions: 5,
      status: { ok: 0, exited: 4, unhandled: 0, crashed: 1, abnormal: 0 },
      crashFree: 0.8,
      firstScreenMs: 10_000 / 5,
      fps: 54,
      crashedPlayers: 1,
      crashFreePlayers: 0.8,
      firstScreenP50: near(2 ** 10.75),
      firstScreenP90: near(2 ** 11.75),
      lengthP50: near(2 ** 6.75),
      players: 5,
      playersWhy: null
    });
    expect(keysOf(v103 ?? {})).toEqual([
      "crashFree",
      "crashFreePlayers",
      "crashedPlayers",
      "day",
      "firstScreenMs",
      "firstScreenP50",
      "firstScreenP90",
      "fps",
      "lengthP50",
      "players",
      "playersWhy",
      "sessions",
      "status",
      "version"
    ]);

    const quality = answerOf(
      await read.quality.summary(test.env, reader, { project, range: threeDays })
    );
    // 13 packets; counters of the fixture; 3 quarantine rows plus 4 over the cap; packet 6 lost 7
    // records; packet 11 started on the device clock; the night's retention deleted nothing.
    expect(quality).toEqual({
      packets: { accepted: 13, duplicate: 3, quarantined: 7, counted: 1 },
      quarantine: [
        { reason: "unknown-name", count: 2 },
        { reason: "wrong-type", count: 1 }
      ],
      dropped: { packets: 1, records: 7 },
      droppedBy: [],
      schemas: [{ schema: "1-0-0", packets: 13 }],
      receipts: { valid: 2, duplicate: 0, invalid: 0, unverified: 1 },
      clock: { server: 12, counter: 0, device: 1 },
      retention: { lastRun: "2026-12-05", deletedPackets: 0 },
      deletes: { pending: 0, overdue: 0, requests: 0, rows: 0, read: 0 },
      approximate: ["duplicate", "quarantined", "counted"]
    });
  });

  it("read: week and month windows, perPlayer, crashedPlayers", async () => {
    const test = await readBench();
    const read = test.app.analytics.read;
    // The 7 days ending on 2026-12-04: P1 to P5 and P9 (11-30) on android, P6 to P8 on ios; the
    // 30 days add P10 (11-10). The version filter does not apply to a window.
    const week = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.active",
        window: "week",
        range: threeDays,
        filters: { version: "1.0.3" },
        by: ["platform"]
      })
    );
    expect(week.ignored).toEqual(["version"]);
    expect(week.rows).toEqual([
      {
        day: "2026-12-04",
        platform: "android",
        count: 6,
        sessions: 6,
        players: null,
        playersWhy: "filter"
      },
      {
        day: "2026-12-04",
        platform: "ios",
        count: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      }
    ]);
    const month = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.active",
        window: "month",
        range: day4
      })
    );
    expect(month.rows).toEqual([
      { day: "2026-12-04", count: 10, sessions: 10, players: null, playersWhy: "filter" }
    ]);

    // 9 session starts (P1 twice) over 8 active players.
    const sessions = answerOf(
      await read.metrics.query(test.env, reader, { project, metric: "sessions.count", range: day4 })
    );
    expect(sessions.rows).toEqual([
      { day: "2026-12-04", count: 9, perPlayer: 9 / 8, sessions: 9, players: 8, playersWhy: null }
    ]);

    // P3 crashed of 8 players; 8 sessions ended, 1 of them crashed. The abnormal end of P5 is none.
    const health = answerOf(
      await read.sessions.health(test.env, reader, { project, range: day4, by: ["day"] })
    );
    expect(health.rows[0]).toMatchObject({
      day: "2026-12-04",
      sessions: 8,
      crashFree: 0.875,
      crashedPlayers: 1,
      crashFreePlayers: 0.875,
      players: 8
    });

    // The retention cohort of 2026-W49: P3 to P8 new on 12-04; P1 and P2 (new on 12-03) back on day 1.
    const retention = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.retention",
        range: day4
      })
    );
    expect(retention.rows).toEqual([
      {
        day: "2026-11-30",
        installWeek: "2026-W49",
        dayN: "1",
        cohort: 6,
        returned: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      }
    ]);
  });

  it("read: a country filter and a folded row give players null with playersWhy filter", async () => {
    const test = await readBench();
    const query = test.app.analytics.read.metrics.query;
    // UA: packets 3, 4, 5, 8, 9, 10 from metrics_detail.
    const country = answerOf(
      await query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: day4,
        filters: { country: "UA" },
        by: ["currency", "where"]
      })
    );
    expect(country.rows).toEqual([
      {
        day: "2026-12-04",
        currency: "gold",
        where: "bank",
        count: hidden,
        sum: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      },
      {
        day: "2026-12-04",
        currency: "gold",
        where: "shop",
        count: 6,
        sum: 60,
        sessions: 6,
        players: null,
        playersWhy: "filter"
      }
    ]);
    // No group folds the two places: never a sum of unique players. The bank packets 3 and 4 are
    // among the 8 shop packets, so the sessions over the places are the larger cell's, 8, not 10
    // (delta R1).
    const folded = answerOf(
      await query(test.env, reader, { project, metric: "economy.spend", range: day4 })
    );
    expect(folded.rows).toEqual([
      { day: "2026-12-04", count: 10, sum: 90, sessions: 8, players: null, playersWhy: "filter" }
    ]);
    const versions = answerOf(
      await query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: day4,
        filters: { version: ["1.0.2", "1.0.3"] },
        by: ["currency", "where"]
      })
    );
    expect(versions.rows[1]).toMatchObject({
      where: "shop",
      count: 8,
      players: null,
      playersWhy: "filter"
    });
    // Grouped by the first key alone the row is the stored `k2 = '*'` cell: 8 players, over 8
    // sessions at least (delta R1).
    const first = answerOf(
      await query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: day4,
        by: ["currency"]
      })
    );
    expect(first.rows).toEqual([
      {
        day: "2026-12-04",
        currency: "gold",
        count: 10,
        sum: 90,
        sessions: 8,
        players: 8,
        playersWhy: null
      }
    ]);
  });

  it("read: fewer than 5 is suppressed, for sessions and for players", async () => {
    const test = await readBench();
    const query = test.app.analytics.read.metrics.query;
    // 1.0.3 gold/shop: packets 3, 4, 5, 8, 9 of P1, P2, P3, P6, P7: 5 sessions and 5 players shown.
    const five = answerOf(
      await query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: day4,
        filters: { version: "1.0.3" },
        by: ["currency", "where"]
      })
    );
    expect(five.rows[1]).toEqual({
      day: "2026-12-04",
      currency: "gold",
      where: "shop",
      count: 5,
      sum: 50,
      sessions: 5,
      players: 5,
      playersWhy: null
    });
    // 1.0.3 on android: starts of packets 3, 4, 5 and 11 (4 sessions) by P1, P2, P3 (3 players).
    const four = answerOf(
      await query(test.env, reader, {
        project,
        metric: "sessions.count",
        range: day4,
        filters: { version: "1.0.3", platform: "android" }
      })
    );
    expect(four.rows).toEqual([
      {
        day: "2026-12-04",
        count: hidden,
        perPlayer: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "few"
      }
    ]);
  });

  it("read: every call leaves one audit row and a refused role leaves one too", async () => {
    const test = await readBench();
    const read = test.app.analytics.read;
    await test.shared.prepare("DELETE FROM audit").run();
    await read.metrics.query(test.env, reader, {
      project,
      metric: "economy.spend",
      range: day4,
      by: ["currency"]
    });
    await read.sessions.health(test.env, reader, { project, range: day4, by: ["device"] });
    await read.quality.summary(test.env, reader, { project, range: day4 });
    const refused = await read.metrics.query(test.env, nobody, {
      project,
      metric: "economy.spend",
      range: day4
    });
    const bad = await read.sessions.health(test.env, reader, {
      project,
      range: { from: "2026-12-05", to: "2026-12-04" },
      by: ["day"]
    });
    const unknown = await read.quality.summary(test.env, reader, { project: "zz001", range: day4 });
    expect(refused).toEqual({ ok: false, status: 403, error: "forbidden" });
    expect(bad).toEqual({ ok: false, status: 400, error: "bad-input" });
    expect(unknown).toEqual({ ok: false, status: 404, error: "not-found" });
    const rita = { actor: "rita@example.com", role: "read", project };
    expect(await auditRows(test.shared)).toEqual([
      {
        ...rita,
        method: "metrics.query",
        detail: { metric: "economy.spend", range: day4, by: ["currency"] }
      },
      { ...rita, method: "sessions.health", detail: { range: day4, by: ["device"] } },
      { ...rita, method: "quality.summary", detail: { range: day4 } },
      {
        actor: "guest@example.com",
        role: "none",
        method: "metrics.query",
        project,
        detail: { error: "forbidden" }
      },
      { ...rita, method: "sessions.health", detail: { error: "bad-input" } },
      {
        ...rita,
        method: "quality.summary",
        project: "zz001",
        detail: { range: day4, error: "not-found" }
      }
    ]);
  });

  it("read: p50 and p90 of a hand-counted fixture are inside the bucket of the true value", async () => {
    const test = await readBench();
    // 2026-12-04 load times 1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000 ms: by nearest rank
    // the median is 2500 (rank 4 of 8) and the 90th percentile 5000 (rank 8).
    const load = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "dist.load",
        range: day4
      })
    );
    const [row] = load.rows;
    expect(row).toEqual({
      p50: 2 ** 11.25,
      p90: 2 ** 12.25,
      count: 8,
      sessions: 8,
      players: null,
      playersWhy: "filter"
    });
    for (const [value, truth] of [
      [row?.p50, 2500],
      [row?.p90, 5000]
    ] as const) {
      const bucket = bucketOf(truth, 2);
      expect(value).toBeGreaterThanOrEqual(edgeOf(bucket, 2));
      expect(value).toBeLessThan(edgeOf(bucket + 1, 2));
    }
  });

  it("read: percentiles over two versions equal those of the merged fixture", async () => {
    const test = await readBench();
    const query = test.app.analytics.read.metrics.query;
    // 1.0.3 alone: 1000, 1500, 2000, 2500, 3000 (5 sessions); 1.0.2 alone: 3500, 4000, 5000 (3).
    const byVersion = answerOf(
      await query(test.env, reader, { project, metric: "dist.load", range: day4, by: ["version"] })
    );
    expect(byVersion.rows).toEqual([
      {
        version: "1.0.2",
        p50: hidden,
        p90: hidden,
        count: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      },
      {
        version: "1.0.3",
        p50: near(2 ** 10.75),
        p90: near(2 ** 11.75),
        count: 5,
        sessions: 5,
        players: null,
        playersWhy: "filter"
      }
    ]);
    // Both versions summed are the eight values of the merged fixture of the test above.
    const both = answerOf(
      await query(test.env, reader, {
        project,
        metric: "dist.load",
        range: day4,
        filters: { version: ["1.0.2", "1.0.3"] }
      })
    );
    expect(both.rows).toEqual([
      {
        p50: 2 ** 11.25,
        p90: 2 ** 12.25,
        count: 8,
        sessions: 8,
        players: null,
        playersWhy: "filter"
      }
    ]);
  });

  it("read: a percentile over a range leaves out a day whose dist is not full and names it", async () => {
    const test = await readBench();
    // The night of 2026-12-05 counts its two packets one a chunk and ends after the first: the
    // cell of packet 12 (1000 ms) is written, `days.dist` of 2026-12-05 stays open.
    const dying = breakOn(counted(test), /->> 0 LIKE 'dist/, 2);
    await expect(
      dailyRun(dying, limitsOf(), Date.parse("2026-12-06T03:23:00Z"), 1)
    ).rejects.toThrow();
    const load = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "dist.load",
        range: threeDays,
        by: ["day"]
      })
    );
    expect(load.detail).toEqual({
      through: "2026-12-04",
      folded: ["2026-12-03", "2026-12-05"],
      missing: []
    });
    expect(load.rows).toEqual([
      {
        day: "2026-12-04",
        p50: 2 ** 11.25,
        p90: 2 ** 12.25,
        count: 8,
        sessions: 8,
        players: null,
        playersWhy: "filter"
      }
    ]);
    const range = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "dist.load",
        range: threeDays
      })
    );
    expect(range.rows).toEqual([
      {
        p50: 2 ** 11.25,
        p90: 2 ** 12.25,
        count: 8,
        sessions: 8,
        players: null,
        playersWhy: "filter"
      }
    ]);
  });

  it("read: sessions.health by device carries firstScreenMs, slowShare and textureMb", async () => {
    const test = await readBench();
    // SM-A266B on 2026-12-04: ends of packets 3, 4, 6 exited, 5 crashed, 7 abnormal; loads 1000,
    // 2000, 4000 (4 GB) and 3000, 5000 (6 GB); fps 60, 50, 40, 30, 20; slow 0.1 to 0.5; textures
    // 200 to 600; P3 crashed. iPhone14 has 3 sessions.
    const health = answerOf(
      await test.app.analytics.read.sessions.health(test.env, reader, {
        project,
        range: day4,
        by: ["device"]
      })
    );
    const [samsung, iphone] = health.rows;
    expect(samsung).toEqual({
      device: "SM-A266B",
      ramGb: "4",
      sessions: 5,
      status: { ok: 0, exited: 3, unhandled: 0, crashed: 1, abnormal: 1 },
      firstScreenMs: 3000,
      fps: 40,
      slowShare: expect.closeTo(0.3, 10),
      textureMb: 400,
      crashedPlayers: 1,
      players: null,
      playersWhy: "filter"
    });
    expect(keysOf(samsung ?? {})).toEqual([
      "crashedPlayers",
      "device",
      "firstScreenMs",
      "fps",
      "players",
      "playersWhy",
      "ramGb",
      "sessions",
      "slowShare",
      "status",
      "textureMb"
    ]);
    expect(iphone).toEqual({
      device: "iPhone14",
      ramGb: "6",
      sessions: hidden,
      players: null,
      playersWhy: "filter"
    });
  });

  it("read: purchase.doneOffer by offer with players", async () => {
    const test = await readBench();
    // P1 to P6 bought through the offer "starter" on 2026-12-04.
    const offers = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "purchase.doneOffer",
        range: day4,
        by: ["offer"]
      })
    );
    expect(offers.rows).toEqual([
      { day: "2026-12-04", offer: "starter", count: 6, sessions: 6, players: 6, playersWhy: null }
    ]);
  });

  it("read: progress.cohort by install week and step, and with days.funnel allowance the read says allowance", async () => {
    const test = await readBench();
    const query = test.app.analytics.read.metrics.query;
    const input = {
      project,
      metric: "progress.cohort",
      range: day4,
      by: ["installWeek", "track", "step", "event"]
    };
    // 2026-W49: intro:start by P1 to P6, intro:complete by P1 to P3.
    const counted0 = answerOf(await query(test.env, reader, input));
    const week = { day: "2026-11-30", installWeek: "2026-W49", track: "main", step: "intro" };
    expect(counted0.rows).toEqual([
      { ...week, event: "complete", players: null, playersWhy: "few" },
      { ...week, event: "start", players: 6, playersWhy: null }
    ]);
    // The next night's read brake allows no chunk: the open week reads allowance.
    await dailyRun(counted(test), limitsOf({ funnelRead: 1 }), Date.parse("2026-12-06T03:23:00Z"));
    const stopped = answerOf(await query(test.env, reader, input));
    expect(stopped.rows).toEqual([
      { ...week, event: "complete", players: null, playersWhy: "allowance" },
      { ...week, event: "start", players: null, playersWhy: "allowance" }
    ]);
  });

  it("read: a part day multiplies players by days.players_scale and the answer is estimated", async () => {
    const test = await readBench(false);
    // A measure of 1 000 rows a chunk and a brake of 1 500 plan 1 of the 2 chunks (5 packets a
    // chunk, 9 packets): chunk 0 holds P1 to P5, who all bought through "starter".
    await test.game
      .prepare("INSERT INTO cursors (name, value) VALUES ('players:read', ?)")
      .bind(JSON.stringify({ rows: 1000, packets: 9 }))
      .run();
    await dailyRun(
      counted(test),
      limitsOf({ playersRead: 1500 }),
      Date.parse("2026-12-05T03:23:00Z"),
      5
    );
    const offers = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "purchase.doneOffer",
        range: day4,
        by: ["offer"]
      })
    );
    expect(offers.estimated).toBe(true);
    expect(offers.rows).toEqual([
      { day: "2026-12-04", offer: "starter", count: 6, sessions: 6, players: 10, playersWhy: null }
    ]);
  });

  it("read: a database error answers 503 stale and leaves the audit row", async () => {
    const test = await readBench();
    await test.shared.prepare("DELETE FROM audit").run();
    const env = { ...test.env, DB_GAME: { prepare: refuse, batch: refuse, exec: refuse } };
    const read = test.app.analytics.read;
    expect(
      await read.metrics.query(env, reader, { project, metric: "sessions.count", range: day4 })
    ).toEqual({
      ok: false,
      status: 503,
      error: "stale"
    });
    expect(
      await read.sessions.health(env, reader, { project, range: day4, by: ["day"] })
    ).toMatchObject({ status: 503 });
    expect(await read.quality.summary(env, reader, { project, range: day4 })).toMatchObject({
      status: 503
    });
    const audit = await auditRows(test.shared);
    expect(audit.map(row => [row.method, row.detail.error])).toEqual([
      ["metrics.query", "stale"],
      ["sessions.health", "stale"],
      ["quality.summary", "stale"]
    ]);
  });
});

/* oxlint-disable unicorn/no-null -- `players: null` is the wire value of a hidden step */
// Debug builds in the funnel (change 2026-12-30-honest-ends, S4): the night keeps the real players of
// each step beside the total, in one chunk and in several, and `progress.cohort` judges by them.
import { describe, expect, it } from "vitest";
import { countFunnel } from "../../rollup/funnel";
import { readNight } from "../../rollup/night";
import type { Actor } from "../../types";
import { type Bench, bench, project } from "./harness";
import { counted, load, table } from "./rollup-bench";

const reader: Actor = { id: "rita@example.com", role: "read" };
const day = "2026-12-04";
const dev = "0.1.0-dev";
const release = "0.1.0";

// Players D1 to D3 have a debug build, R1 to R5 a release, B one packet of each. The second
// character spreads them over the chunks.
const debuggers = ["Da", "Db", "Dc"];
const real = ["Ra", "Rb", "Rc", "Rd", "Re"];
const both = "Bd";

/** The players of each step by version, one packet each. */
const stepPlayers: [step: string, version: string, players: string[]][] = [
  ["devOnly", dev, debuggers.slice(0, 2)],
  ["few", dev, debuggers],
  ["few", release, real.slice(0, 2)],
  ["many", dev, debuggers],
  ["many", release, real],
  ["both", release, [...real.slice(0, 4), both]],
  ["both", dev, [both]]
];

// Counted by hand from the list above: step, players, behind, real, estimated.
const realTable = [
  ["both:start", 5, 5, 4, 0],
  ["devOnly:start", 2, 2, 0, 0],
  ["few:start", 5, 5, 2, 0],
  ["many:start", 8, 8, 5, 0]
];
const realSql = "SELECT step, players, behind, real, estimated FROM funnel_steps ORDER BY step";

/** A bench with the packets of the steps on 2026-12-04 (install week 2026-W49). */
async function stepsBench(): Promise<Bench> {
  const test = await bench();
  const packets = stepPlayers.flatMap(([step, version, players]) =>
    players.map(player => ({ step, version, player: player.padEnd(22, "x") }))
  );
  await test.game.batch([
    test.game.prepare("INSERT INTO days (day, first_id) VALUES (?, 1)").bind(day),
    ...packets.map(({ step, version, player }, index) =>
      test.game
        .prepare(
          "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (?1, 'p-' || ?1, ?2, 0, '1-0-0', ?3, 31, 'android', '14', 'en', 'UA', ?4, '2026-W49', 1, 's', 0, 0, '[]', ?5, '{}')"
        )
        .bind(index + 1, day, version, player, JSON.stringify([`main\u001F${step}:start`]))
    )
  ]);
  return test;
}

/** Counts the funnel of 2026-12-04 in chunks of `chunkPackets`, all of them planned. */
async function countSteps(test: Bench, chunkPackets: number) {
  await test.game
    .prepare(
      "INSERT OR REPLACE INTO cursors (name, value) VALUES ('funnel:read', '{\"rows\":1,\"packets\":24}')"
    )
    .run();
  const database = counted(test);
  return countFunnel(database, await readNight(database, day), {
    on: true,
    funnelRead: 1_000_000,
    allowance: { left: 20_000, rows: 0 },
    chunkPackets
  });
}

describe("funnel: debug builds", { timeout: 30_000 }, () => {
  // Catches the real players miscounted (a player with both builds taken for a real one), the two
  // ways of counting that disagree, and a value left at the copy of the migration (`real` equal to
  // `behind`) because the upsert compares the total only.
  it("one chunk and several chunks give the same real players, also over a row that differs in real alone", async () => {
    for (const [chunkPackets, chunks] of [
      [50_000, 1],
      [8, 3]
    ] as const) {
      const test = await stepsBench();
      await test.game
        .prepare(
          "INSERT INTO funnel_steps (week, track, step, players, behind, real, estimated) VALUES ('2026-W49', 'main', 'devOnly:start', 2, 2, 2, 0)"
        )
        .run();
      expect(await countSteps(test, chunkPackets)).toEqual({ chunks, done: chunks });
      expect(await table(test.game, realSql)).toEqual(realTable);
    }
  });

  // Catches `real` multiplied by the chunks that were not counted: a step of 3 real players of whom
  // half were counted would pass the rule as 6.
  it("a night that counted one chunk of two multiplies the players and leaves real as counted", async () => {
    const test = await bench();
    await load(test.game, "funnel");
    const database = counted(test);
    // No measure yet: one chunk of two, and it holds player B alone.
    await countFunnel(database, await readNight(database, "2026-12-13"), {
      on: true,
      funnelRead: 1_000_000,
      allowance: { left: 20_000, rows: 0 },
      chunkPackets: 4
    });
    expect(await table(test.game, realSql)).toEqual([["intro:start", 2, 1, 1, 1]]);
  });

  // Catches a step of testers still hidden, a mixed step shown because its total passes the rule
  // (the debug players are known, so the real ones could be worked out), a mixed step marked as
  // debug, and a mark or a value on a row that folds several steps.
  it("progress.cohort shows a step of debug players with debug: true and judges a mixed one by its real players", async () => {
    const test = await stepsBench();
    await countSteps(test, 50_000);
    const cohort = async (by: string[]) => {
      const answer = await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "progress.cohort",
        range: { from: day, to: day },
        by
      });
      if (!answer.ok) throw new Error(`refused ${answer.status}`);
      return answer.value.rows;
    };
    const week = { day: "2026-11-30" };
    const few = { players: null, playersWhy: "few" };
    expect(await cohort(["step"])).toEqual([
      { ...week, step: "both", ...few },
      { ...week, step: "devOnly", players: 2, playersWhy: null, debug: true },
      { ...week, step: "few", ...few },
      { ...week, step: "many", players: 8, playersWhy: null }
    ]);
    expect(await cohort(["installWeek"])).toEqual([
      { ...week, installWeek: "2026-W49", players: null, playersWhy: "filter" }
    ]);
  });
});

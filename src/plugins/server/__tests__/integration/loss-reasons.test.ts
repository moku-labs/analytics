// The phone's losses split by reason on the server (change 2026-12-13-loss-reasons, unit 3): the
// cleaned `droppedBy` in the stored body, one `dropped.reason` cell a reason through the unchanged
// hourly statement, its charge against `metricsRows`, the night that writes no detail or players
// for it and reserves no row for it, and `quality.summary.droppedBy`. Each test builds its own
// bench and sends a handful of packets.
import { describe, expect, it } from "vitest";
import type { Packet, Platform } from "../../../../protocol";
import { keptAt, limits } from "../../../../protocol";
import { lossReasons } from "../../../../protocol/losses";
import { stepDown } from "../../budget";
import { playersPackets } from "../../rollup/bounds";
import { type NightStats, needsOf, readNight } from "../../rollup/night";
import type { Actor, RunNeeds } from "../../types";
import {
  at,
  type Bench,
  type BenchOptions,
  bench,
  nightsDone,
  packet,
  playerA,
  playerB,
  playerC,
  project,
  rows,
  send
} from "./harness";
import { readHttp } from "./read-bench";
import { single, table } from "./rollup-bench";

const reader: Actor = { id: "rita@example.com", role: "read" };
const game = `/v1/read/projects/${project}`;
const day4 = "2026-12-04";
const day5 = "2026-12-05";

/** A `droppedBy` as a sender writes it: known names, unknown names, anything. */
type RawLosses = Record<string, number>;

/** The `from` block of the test packet with another version and platform. */
function fromOf(version: string, platform: Platform): Packet["from"] {
  return { ...packet("p").from, version, platform };
}

/**
 * The body of a packet with `dropped` and, when `split` is true, the `droppedBy` the sender chose.
 * The same call with `split` false is the packet of a game before this change.
 */
function body(
  id: string,
  dropped: number,
  losses: RawLosses | undefined,
  options: { split?: boolean; player?: string; patch?: Partial<Packet> } = {}
): string {
  const base = packet(id, options.player ?? playerA, { dropped, ...options.patch });
  const split = options.split ?? true;
  return JSON.stringify(losses && split ? { ...base, droppedBy: losses } : base);
}

/** The ten reasons and `unknown` names beyond them, each with the same count. */
function fullField(unknown: number, count = 1): RawLosses {
  const names = [...lossReasons, ...Array.from({ length: unknown }, (_, index) => `x.n${index}`)];
  return Object.fromEntries(names.map(name => [name, count]));
}

/** The stored bodies, parsed, by packet id. */
async function bodiesOf(database: D1Database): Promise<Map<string, Record<string, unknown>>> {
  const stored = await rows<{ packet: string; body: string }>(
    database,
    "SELECT packet, body FROM packets"
  );
  return new Map(stored.map(row => [row.packet, JSON.parse(row.body)]));
}

/** The `dropped.reason` facts of a stored packet. */
async function reasonFactsOf(database: D1Database, id: string): Promise<unknown[][]> {
  const facts = await single(database, "SELECT facts FROM packets WHERE packet = ?", id);
  const parsed: unknown[][] = JSON.parse(String(facts));
  return parsed.filter(fact => fact[0] === "dropped.reason");
}

/** The rows of `dropped.reason` in `metrics`. */
function reasonRows(database: D1Database): Promise<unknown> {
  return single(database, "SELECT COUNT(*) FROM metrics WHERE metric = 'dropped.reason'");
}

/**
 * The three packets of S1: an old game's `p-old` on 2026-12-04 (dropped 7, no field), then on
 * 2026-12-05 `p-new` (dropped 5, two reasons) and `p-next` (a reason this server does not know).
 */
async function sendLosses(test: Bench) {
  at("2026-12-04T10:00:00Z");
  const old = await send(test, body("p-old", 7, undefined));
  at("2026-12-05T10:00:00Z");
  const fresh = await send(test, body("p-new", 5, { "records.buffer": 3, "fields.removed": 2 }));
  const next = await send(test, body("p-next", 4, { "records.buffer": 1, "records.shiny": 3 }));
  return [old, fresh, next];
}

/**
 * A bench whose night of 2026-12-04 is marked done, so an hourly run on 2026-12-05 counts the
 * window and finishes no night.
 */
async function dayBench(options: BenchOptions = {}): Promise<Bench> {
  const test = await bench(options);
  await nightsDone(test.game, day4);
  return test;
}

/** One hourly run, at 10:17 on 2026-12-05 unless told. */
function hourly(test: Bench, time = "2026-12-05T10:17:00Z") {
  at(time);
  return test.app.analytics.rollup.hourly(test.env);
}

/** A player id that sampling at 1 in 2 keeps. */
function sampledPlayer(): string {
  const candidates = [
    playerA,
    playerB,
    playerC,
    ...["Kk", "Ll", "Mm", "Nn"].map(name => name.padEnd(22, "x"))
  ];
  const kept = candidates.find(id => keptAt(id, 2));
  if (!kept) throw new Error("no candidate player is kept at 1 in 2");
  return kept;
}

/** The answer of a read that must succeed. */
function answerOf<T>(
  result: { ok: true; value: T } | { ok: false; status: number; error: string }
): T {
  if (!result.ok) throw new Error(`refused ${result.status} ${result.error}`);
  return result.value;
}

describe("loss reasons: ingest and the stored packet", { timeout: 30_000 }, () => {
  // Catches a field lost between `checkPacket` and the body column, the raw field stored, an old
  // game refused, a newer game's reason quarantined, and a free name from a packet in storage.
  it("ingest stores the cleaned split and leaves an old game's packet as it was", async () => {
    const test = await dayBench();
    const answers = await sendLosses(test);
    expect(answers.map(answer => answer.body.status)).toEqual(["accepted", "accepted", "accepted"]);

    const bodies = await bodiesOf(test.game);
    const fresh = bodies.get("p-new") ?? {};
    expect(fresh.droppedBy).toEqual({ "records.buffer": 3, "fields.removed": 2 });
    const keys = Object.keys(fresh);
    expect(keys.indexOf("droppedBy")).toBe(keys.indexOf("dropped") + 1);
    const old = bodies.get("p-old") ?? {};
    expect(Object.keys(old)).toEqual(keys.filter(key => key !== "droppedBy"));

    expect(bodies.get("p-next")?.droppedBy).toEqual({ "records.buffer": 1, other: 3 });
    expect(
      await single(
        test.game,
        "SELECT COUNT(*) FROM packets WHERE body LIKE '%shiny%' OR facts LIKE '%shiny%'"
      )
    ).toBe(0);
    expect(await single(test.game, "SELECT COUNT(*) FROM quarantine")).toBe(0);
  });

  // Catches a read that rebuilds the packet from named fields and drops the split, in the
  // one-packet read and in the export.
  it("the stored packet is returned with its split", async () => {
    const test = await dayBench();
    await sendLosses(test);
    const split = { "records.buffer": 3, "fields.removed": 2 };

    const one = await readHttp(test, "admin", `${game}/packets/p-new`);
    expect(one.status).toBe(200);
    expect((one.body as Record<string, unknown>).droppedBy).toEqual(split);
    const old = await readHttp(test, "admin", `${game}/packets/p-old`);
    expect(old.status).toBe(200);
    expect(Object.keys(old.body as object)).not.toContain("droppedBy");

    const part = await readHttp(test, "admin", `${game}/players/export`, { id: playerA });
    expect(part.status).toBe(200);
    const packets = (part.body as { packets: Record<string, unknown>[] }).packets;
    const byId = new Map(packets.map(each => [each.packet, each]));
    expect(byId.get("p-new")?.droppedBy).toEqual(split);
    expect(Object.keys(byId.get("p-old") ?? { droppedBy: 1 })).not.toContain("droppedBy");
  });

  // Catches a packet that writes thousands of metric rows (rule 3): a field over the key cap is
  // left out whole, and a field at the cap makes 11 facts, the ten reasons and `other`.
  it("a hostile packet cannot multiply cells", async () => {
    const test = await dayBench();
    at("2026-12-05T10:00:00Z");
    const unknownAtCap = limits.lossKeys - lossReasons.length;
    const over = await send(test, body("h-33", 1, fullField(unknownAtCap + 1)));
    const full = await send(test, body("h-32", 1, fullField(unknownAtCap)));
    expect([over.body.status, full.body.status]).toEqual(["accepted", "accepted"]);
    const bodies = await bodiesOf(test.game);
    expect(Object.keys(bodies.get("h-33") ?? {})).not.toContain("droppedBy");
    expect(await reasonFactsOf(test.game, "h-33")).toEqual([]);
    expect(await reasonFactsOf(test.game, "h-32")).toHaveLength(lossReasons.length + 1);

    // The same field from the three other pairs of 2 versions and 2 platforms: 11 rows a pair.
    const pairs = [
      ["1.0.3", "ios"],
      ["1.0.2", "android"],
      ["1.0.2", "ios"]
    ] as const;
    for (const [index, [version, platform]] of pairs.entries()) {
      const patch = { from: fromOf(version, platform) };
      await send(test, body(`h-pair-${index}`, 1, fullField(unknownAtCap), { patch }));
    }
    await hourly(test);
    expect(await reasonRows(test.game)).toBe((lossReasons.length + 1) * 4);
  });

  // Catches a packet that makes more than 11 rows by any choice of names, when a forger gives
  // every packet a version of its own.
  it("forged versions make 11 rows a packet and no more", async () => {
    const test = await dayBench();
    at("2026-12-05T10:00:00Z");
    const unknownAtCap = limits.lossKeys - lossReasons.length;
    for (const version of ["9.9.1", "9.9.2", "9.9.3"]) {
      const patch = { from: fromOf(version, "android") };
      await send(test, body(`f-${version}`, 1, fullField(unknownAtCap), { patch }));
    }
    await hourly(test);
    expect(await reasonRows(test.game)).toBe((lossReasons.length + 1) * 3);
  });
});

/** `days.metrics_rows` of 2026-12-05 after each of two hourly runs, a packet before each. */
async function charges(split: boolean): Promise<{ after: number[]; cells: unknown }> {
  const test = await dayBench();
  const losses = { "records.buffer": 2, "errors.limit": 1 };
  const used = () => single(test.game, "SELECT metrics_rows FROM days WHERE day = ?", day5);
  at("2026-12-05T10:00:00Z");
  await send(test, body("c-1", 3, losses, { split }));
  await hourly(test);
  const first = Number(await used());
  at("2026-12-05T10:30:00Z");
  await send(test, body("c-2", 3, losses, { split }));
  await hourly(test, "2026-12-05T11:17:00Z");
  const second = Number(await used());
  return { after: [first, second], cells: await reasonRows(test.game) };
}

/**
 * Five packets that lost 3 records each, with or without the split, after the hourly run:
 * `quality.summary.dropped` and `metrics.query` of the two totals, with and without `by: ["k1"]`.
 */
async function totals(split: boolean) {
  const test = await dayBench();
  at("2026-12-05T10:00:00Z");
  for (const id of ["t-1", "t-2", "t-3", "t-4", "t-5"]) {
    await send(test, body(id, 3, { "records.buffer": 2, "errors.limit": 1 }, { split }));
  }
  await hourly(test);
  at("2026-12-05T12:00:00Z");
  const read = test.app.analytics.read;
  const range = { from: day5, to: day5 };
  const summary = answerOf(await read.quality.summary(test.env, reader, { project, range }));
  const queries = [];
  for (const metric of ["dropped.records", "dropped.packets"]) {
    for (const by of [undefined, ["k1"]]) {
      const input = { project, metric, range, ...(by ? { by } : {}) };
      queries.push(answerOf(await read.metrics.query(test.env, reader, input)).rows);
    }
  }
  return { dropped: summary.dropped, queries };
}

describe("loss reasons: the hourly cells and their charge", { timeout: 30_000 }, () => {
  // Catches packets counted where losses are asked (or the reverse), and the sample forgotten.
  it("the hourly run writes one cell a reason", async () => {
    const test = await dayBench();
    await sendLosses(test);
    const kept = sampledPlayer();
    const sampled = await send(
      test,
      body(
        "p-sampled",
        3,
        { "records.off": 3 },
        {
          player: kept,
          patch: { session: { id: "s-2", sample: 2 } }
        }
      )
    );
    expect(sampled.body.status).toBe("accepted");
    await hourly(test);
    expect(
      await table(
        test.game,
        "SELECT k1, k2, count, sum, sessions FROM metrics WHERE metric = 'dropped.reason' ORDER BY k1"
      )
    ).toEqual([
      ["fields.removed", "", 2, 0, 1],
      ["other", "", 3, 0, 1],
      ["records.buffer", "", 4, 0, 2],
      ["records.off", "", 6, 0, 1]
    ]);
  });

  // Catches a cost statement that counts table rows and forgets the charge, and a later change of
  // the upsert that silently changes the charge: the second run rewrites the two reason cells and
  // pays for them again.
  it("every hourly run that touches a reason cell is charged for it", async () => {
    const withSplit = await charges(true);
    const without = await charges(false);
    const [first = 0, second = 0] = withSplit.after;
    const [plainFirst = 0, plainSecond = 0] = without.after;
    expect(second).toBeGreaterThan(first);
    expect(first - plainFirst).toBe(2);
    expect(second - first - (plainSecond - plainFirst)).toBe(2);
    expect(withSplit.cells).toBe(2);
    expect(without.cells).toBe(0);
  });

  // Catches reason cells written past the day's limit (rule 3).
  it("no reason cell at an allowance of 0", async () => {
    const test = await dayBench({ limits: { metricsRows: 50 } });
    at("2026-12-05T10:00:00Z");
    await send(test, body("a-1", 3, { "records.buffer": 2, "errors.limit": 1 }));
    await test.game.prepare("UPDATE days SET metrics_rows = 50").run();
    const stopped = await hourly(test);
    expect(stopped.games[0]).toMatchObject({ note: "allowance", rows: 0 });
    expect(await reasonRows(test.game)).toBe(0);
    expect(
      await single(test.game, "SELECT value FROM cursors WHERE name = 'hourly'")
    ).toBeUndefined();

    await test.game.prepare("UPDATE days SET metrics_rows = 0").run();
    await hourly(test, "2026-12-05T11:17:00Z");
    expect(await reasonRows(test.game)).toBe(2);
  });
});

describe("loss reasons: the read", { timeout: 30_000 }, () => {
  // Catches a reason cell summed into a total: every "losses" number on the console would double.
  it("the totals do not move", async () => {
    const withSplit = await totals(true);
    const without = await totals(false);
    expect(withSplit.dropped).toEqual({ packets: 5, records: 15 });
    expect(withSplit).toEqual(without);
  });

  // Catches an order that changes between calls, a missing key the console has to guess, and a
  // role that lost the read.
  it("quality.summary returns the split in the contract's order", async () => {
    const test = await dayBench();
    await sendLosses(test);
    await hourly(test);
    at("2026-12-05T12:00:00Z");
    const split = [
      { reason: "records.buffer", count: 4, packets: 2 },
      { reason: "fields.removed", count: 2, packets: 1 },
      { reason: "other", count: 3, packets: 1 }
    ];
    const read = test.app.analytics.read;
    const both = answerOf(
      await read.quality.summary(test.env, reader, { project, range: { from: day4, to: day5 } })
    );
    expect(both.droppedBy).toEqual(split);
    expect(both.dropped).toEqual({ packets: 3, records: 16 });

    // 2026-12-04 holds only the old game's packet: its losses, and no split.
    const old = answerOf(
      await read.quality.summary(test.env, reader, { project, range: { from: day4, to: day4 } })
    );
    expect(old.droppedBy).toEqual([]);
    expect(old.dropped).toEqual({ packets: 1, records: 7 });

    for (const role of ["admin", "dev", "read"] as const) {
      const answer = await readHttp(test, role, `${game}/quality`, {
        range: { from: day4, to: day5 }
      });
      expect(answer.status, role).toBe(200);
      expect((answer.body as { droppedBy: unknown }).droppedBy, role).toEqual(split);
    }
  });
});

/** Packets of 2026-12-04, with or without the split, and the hourly run of 03:17 on 2026-12-05. */
async function nightBench(split: boolean): Promise<Bench> {
  const test = await bench();
  at("2026-12-04T10:00:00Z");
  // s-1: the ten reasons and an unknown name, 11 facts of a count of 3 each (so a fact is not its
  // count); s-2: no split, another group.
  await send(test, body("s-1", 33, fullField(1, 3), { split }));
  const patch = { from: fromOf("1.0.2", "ios") };
  await send(test, body("s-2", 2, undefined, { player: playerB, patch }));
  at("2026-12-05T03:17:00Z");
  await test.app.analytics.rollup.hourly(test.env);
  return test;
}

/** The night's counts and needs of 2026-12-04. */
async function needsNow(test: Bench): Promise<{ stats: NightStats; needs: RunNeeds }> {
  const night = await readNight(test.game, day4);
  return { stats: night.stats, needs: needsOf(night, playersPackets) };
}

/** The night of 2026-12-04 with `rowsLeft` metric rows left, or the project's whole limit. */
async function runNight(test: Bench, rowsLeft?: number): Promise<void> {
  if (rowsLeft !== undefined) {
    const used = 20_000 - rowsLeft;
    await test.game
      .prepare("UPDATE days SET metrics_rows = ?1 WHERE day = ?2")
      .bind(used, day4)
      .run();
  }
  at("2026-12-05T03:23:00Z");
  await test.app.analytics.rollup.daily(test.env);
}

/** The rows of a metric in a table. */
function countIn(test: Bench, from: "metrics_detail" | "metric_players", metric: string) {
  return single(test.game, `SELECT COUNT(*) FROM ${from} WHERE metric = ?`, metric);
}

/** The needs of the night bench, then with s-1 deleted, then with every packet deleted. */
async function needsSteps(split: boolean) {
  const test = await nightBench(split);
  const whole = await needsNow(test);
  await test.game.prepare("DELETE FROM packets WHERE packet = 's-1'").run();
  const oneGone = await needsNow(test);
  await test.game.prepare("DELETE FROM packets").run();
  const allGone = await needsNow(test);
  return { whole, oneGone, allGone };
}

/** Whether every need is a whole number from 0. */
function sane(needs: RunNeeds): boolean {
  return Object.values(needs).every(value => Number.isInteger(value) && value >= 0);
}

describe("loss reasons: the night", { timeout: 30_000 }, () => {
  // Catches a detail row per reason, country and install week, and a players count nobody reads,
  // with the detail full and with it folded.
  it("no players and no detail for the split", async () => {
    const full = await nightBench(true);
    await runNight(full);
    expect(await table(full.game, "SELECT detail, players FROM days WHERE day = ?", day4)).toEqual([
      ["full", "full"]
    ]);
    expect(await countIn(full, "metric_players", "dropped.reason")).toBe(0);
    expect(await countIn(full, "metrics_detail", "dropped.reason")).toBe(0);
    expect(await countIn(full, "metrics_detail", "dropped.records")).toBeGreaterThan(0);

    const folded = await nightBench(true);
    const { needs } = await needsNow(folded);
    const rowsLeft = needs.hourly + needs.folded;
    expect(stepDown(rowsLeft, needs).detail).toBe("folded");
    await runNight(folded, rowsLeft);
    expect(await single(folded.game, "SELECT detail FROM days WHERE day = ?", day4)).toBe("folded");
    expect(await countIn(folded, "metrics_detail", "dropped.reason")).toBe(0);
    expect(await countIn(folded, "metrics_detail", "dropped.records")).toBeGreaterThan(0);
  });

  // Catches a negative need that makes `stepDown` plan everything on a day at its limit, the night
  // folding or dropping its detail for rows it never writes, and the reason cells sized into the
  // nightly players count.
  it("the night reserves no row it will not write", async () => {
    const withSplit = await needsSteps(true);
    const without = await needsSteps(false);
    const split = withSplit.whole;
    const plain = without.whole;

    // s-1 made 11 reason cells (one group) from 11 reason facts.
    expect(split.stats.reasonCells).toBe(lossReasons.length + 1);
    expect(split.stats.reasonFacts).toBe(lossReasons.length + 1);
    expect(plain.stats.reasonCells).toBe(0);
    expect(plain.stats.reasonFacts).toBe(0);
    expect(split.stats.counted).toBe(plain.stats.counted);
    const reasons = split.stats.reasonCells;
    expect(split.needs).toEqual({ ...plain.needs, hourly: plain.needs.hourly + reasons });

    // The plan with the split is the plan without it on reasonCells rows fewer.
    const foldedAt = plain.needs.hourly + plain.needs.folded + reasons;
    const fullAt = plain.needs.hourly + plain.needs.detail + reasons;
    const plans = [foldedAt, fullAt, 20_000].map(rowsLeft => {
      const plan = stepDown(rowsLeft, split.needs);
      expect(plan).toEqual(stepDown(rowsLeft - reasons, plain.needs));
      return plan;
    });
    expect(plans).toEqual([
      { detail: "folded", dist: false, players: false, funnel: false },
      { detail: "full", dist: false, players: false, funnel: false },
      { detail: "full", dist: true, players: true, funnel: true }
    ]);

    // A forget deleted the packet that carried the split: the cells keep its facts.
    for (const step of [withSplit.oneGone, withSplit.allGone]) expect(sane(step.needs)).toBe(true);
    const lower = without.oneGone.needs.detail - withSplit.oneGone.needs.detail;
    expect(lower).toBeGreaterThanOrEqual(0);
    expect(lower).toBeLessThanOrEqual(lossReasons.length + 1);
    const { folded, detail, dist } = without.allGone.needs;
    expect(withSplit.allGone.needs).toMatchObject({ folded, detail, dist });
  });
});

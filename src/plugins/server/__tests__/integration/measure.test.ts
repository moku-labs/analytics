// A manual measurement, skipped by default: one hourly batch and one nightly chunk of each part
// over a generated day of 50 000 packets with realistic facts, on local miniflare (the players
// count has no read measure yet, so it does one chunk of 10 000 packets). Run with
// `env ROLLUP_MEASURE=1 bunx vitest run src/plugins/server/__tests__/integration/measure.test.ts`.
// The numbers are local miniflare numbers, not Cloudflare's; they are printed, not asserted.
import { describe, expect, it } from "vitest";
import type { RunPlan } from "../../budget/api";
import { writeDayCells } from "../../rollup/cells";
import { countDistribution } from "../../rollup/dist";
import { countFunnel } from "../../rollup/funnel";
import { hourlyRun } from "../../rollup/hourly";
import { readNight } from "../../rollup/night";
import { countPlayers } from "../../rollup/players";
import { bench } from "./harness";
import { counted, limitsOf } from "./rollup-bench";

const packets = 50_000;
const day = "2026-12-04";
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** A small deterministic generator, so every run measures the same day. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

type Fact = [string, string, string, number, number];

/** The facts of one packet: a session start, often an end, perf, steps, economy, game cells. */
function factsOf(next: () => number, device: string, ram: string): Fact[] {
  const pick = (list: readonly string[]) => list[Math.floor(next() * list.length)] ?? "";
  const ms = Math.floor(500 + next() * 6000);
  const facts: Fact[] = [
    ["sessions.count", "", "", 1, ms],
    ["sessions.clock", "server", "", 1, 0],
    ["sessions.loadDevice", device, ram, 1, ms],
    ["dist.load", String(Math.floor(next() * 30)), "", 1, 0],
    ["perf.fps", device, ram, 1, 55],
    ["perf.slowShare", device, ram, 1, 0.04],
    ["perf.textureMb", device, ram, 1, 180],
    ["packets.schema", "1-0-0", "", 1, 0]
  ];
  if (next() < 0.6) {
    const status = pick(["exited", "ok", "crashed", "abnormal"]);
    const screen = pick(["board", "shop", "map", "menu"]);
    facts.push(
      ["sessions.status", status, "", 1, 0],
      ["sessions.byDevice", status, device, 1, 0],
      ["sessions.byRam", status, ram, 1, 0],
      ["sessions.byScreen", status, screen, 1, 0],
      ["sessions.length", "", "", 1, 300],
      ["dist.length", String(Math.floor(next() * 30)), "", 1, 0]
    );
  }
  for (let step = 0; step < 5; step += 1) {
    facts.push(["progress.steps", "main", `level${Math.floor(next() * 40)}:complete`, 1, 0]);
  }
  for (const currency of ["gold", "gems"]) {
    facts.push(
      [`economy.spend`, currency, pick(["shop", "upgrade", "boost", "skin", "revive"]), 1, 20],
      [`economy.earn`, currency, pick(["level", "chest", "daily"]), 1, 30],
      ["dist.balance", currency, String(Math.floor(next() * 14)), 1, 0]
    );
  }
  for (let index = 0; index < 6; index += 1) {
    facts.push([`game.event${index}`, pick(["a", "b", "c"]), pick(["x", "y"]), 1, 0]);
  }
  return facts;
}

/** 50 000 packet rows of one day: 10 000 players, 3 versions, 3 platforms, 20 phones. */
function rowsOf(game: D1Database): D1PreparedStatement[] {
  const next = random(7);
  const players = Array.from({ length: 10_000 }, () =>
    Array.from({ length: 22 }, () => alphabet[Math.floor(next() * 64)]).join("")
  );
  const insert = game.prepare(
    "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (?, ?, ?, 0, '1-0-0', ?, 31, ?, '14', ?, ?, 'en', ?, ?, ?, 1, ?, 40, 0, ?, ?, '{}')"
  );
  return Array.from({ length: packets }, (_, index) => {
    const device = `phone-${Math.floor(next() * 20)}`;
    const ram = String(2 + Math.floor(next() * 4) * 2);
    const steps = [`main\u001Flevel${Math.floor(next() * 40)}:complete`];
    return insert.bind(
      index + 1,
      `p-${index + 1}`,
      day,
      ["1.0.1", "1.0.2", "1.0.3"][index % 3],
      ["android", "ios", "web"][Math.floor(next() * 3)],
      device,
      Number(ram),
      ["UA", "PL", "DE", "US", "GB", "FR", "ES", "IT", "BR", ""][Math.floor(next() * 10)],
      players[Math.floor(next() * players.length)],
      ["2026-W46", "2026-W47", "2026-W48", "2026-W49"][Math.floor(next() * 4)],
      `s-${index}`,
      JSON.stringify(factsOf(next, device, ram)),
      JSON.stringify(steps)
    );
  });
}

/** Seconds and rows written of one measured step. */
async function measure(
  test: Awaited<ReturnType<typeof bench>>,
  name: string,
  work: () => Promise<unknown>
): Promise<void> {
  const written = test.tally.written;
  const read = test.tally.read;
  const started = performance.now();
  await work();
  const seconds = (performance.now() - started) / 1000;
  const rows = test.tally.written - written;
  // oxlint-disable-next-line no-console -- the measurement is read from the test's output
  console.log(
    `${name}: ${seconds.toFixed(2)} s, ${rows} rows written, ${test.tally.read - read} rows read`
  );
}

describe("rollup measurement (manual)", () => {
  it.skipIf(!process.env.ROLLUP_MEASURE)(
    "one hourly batch and one chunk of each nightly part over 50 000 packets",
    async () => {
      const test = await bench();
      const statements = rowsOf(test.game);
      for (let start = 0; start < statements.length; start += 1000) {
        await test.game.batch(statements.slice(start, start + 1000));
      }
      await test.game.prepare("INSERT INTO days (day, first_id) VALUES (?, 1)").bind(day).run();
      const database = counted(test);
      const limits = limitsOf({ metricsRows: 10_000_000, funnelRead: 100_000_000 });
      const now = Date.parse(`${day}T23:17:00Z`);
      await measure(test, "hourly batch", () => hourlyRun(database, limits, now));
      const night = await readNight(database, day);
      const allowance = { left: 10_000_000, rows: 0 };
      const plan: RunPlan = { detail: "full", dist: true, players: true, funnel: true };
      await measure(test, "day cells and detail batch", () =>
        writeDayCells(database, night, plan, allowance)
      );
      await measure(test, "dist chunk", () =>
        countDistribution(database, night, { on: true, allowance })
      );
      await measure(test, "metric_players chunk", () =>
        countPlayers(database, night, { on: true, playersRead: 100_000_000, allowance })
      );
      await measure(test, "funnel chunk", () =>
        countFunnel(database, night, { on: true, funnelRead: 100_000_000, allowance })
      );
      expect(allowance.rows).toBeGreaterThan(0);
    },
    600_000
  );
});

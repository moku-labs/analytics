// The read bounds of the sweep (delta spec A3, A4), measured on a real local D1 by the tally of
// `meta.rows_read` and asserted as the measured numbers: the listing, one walking step, one ending
// slice, and one pass for 50 ids against one pass for a single id active on the same days.
import { describe, expect, it } from "vitest";
import type { StepOutcome } from "../../forget/step";
import { cursorOf, forget, step } from "./forget-kit";
import { at, type Bench, bench, playerB } from "./harness";

/** The 50 ids of the fixture. */
const fifty = Array.from({ length: 50 }, (_, index) =>
  `F${String(index).padStart(2, "0")}`.padEnd(22, "x")
);

const days = ["2026-12-03", "2026-12-04", "2026-12-05"];

/**
 * One statement that inserts the rows of `list`, in order, from one JSON literal: a statement per
 * row would cost a call into the worker each. `select` holds SQL over `value`, one element.
 */
const fill = (table: string, columns: string, select: string, list: unknown[]): string =>
  `INSERT INTO ${table} (${columns}) SELECT ${select} FROM json_each('${JSON.stringify(list).replaceAll("'", "''")}') ORDER BY key`;

/** The SQL that reads one key of the element of a `fill` row. */
const pick = (key: string): string => `json_extract(value, '$.${key}')`;

/**
 * 50 players with one packet on each of 12-03, 12-04 and 12-05 (ids 1 to 150), the newest packet
 * of the table B's (151), 20 quarantine rows (one holding the first id) and 40 issue pairs of other
 * players, all in one `exec` call; the clock is 12-05 10:05.
 */
async function fiftyBench(): Promise<Bench> {
  const test = await bench();
  const packets: { id: number; packet: string; day: string; player: string }[] = [];
  const playerDays: { day: string; player: string }[] = [];
  for (const [dayIndex, day] of days.entries()) {
    for (const [index, player] of fifty.entries()) {
      const id = dayIndex * 50 + index + 1;
      packets.push({ id, packet: `p-${id}`, day, player });
      playerDays.push({ day, player });
    }
  }
  packets.push({ id: 151, packet: "p-151", day: "2026-12-05", player: playerB });
  const bodies = Array.from({ length: 20 }, (_, index) =>
    index === 0 ? `{"player":{"id":"${fifty[0]}"}}` : `{"player":{"id":"q${index}"}}`
  );
  const pairs = Array.from({ length: 40 }, (_, index) => ({
    raw: `r${index % 4}`,
    player: `other${index}`.padEnd(22, "x")
  }));
  await test.game.exec(
    [
      fill(
        "days",
        "day, first_id",
        `${pick("day")}, ${pick("firstId")}`,
        days.map((day, dayIndex) => ({ day, firstId: dayIndex * 50 + 1 }))
      ),
      fill(
        "packets",
        "id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body",
        `${pick("id")}, ${pick("packet")}, ${pick("day")}, 0, '1-0-0', '1.0.3', 31, 'android', '14', 'en', 'UA', ${pick("player")}, '2026-W49', 1, 's', 1, 0, '[]', '', '{}'`,
        packets
      ),
      fill(
        "player_days",
        "day, player, version, platform, country, sample",
        `${pick("day")}, ${pick("player")}, '1.0.3', 'android', 'UA', 1`,
        playerDays
      ),
      fill(
        "players",
        "player, first_day, first_week, version, platform, country, last_month",
        "value, '2026-12-03', '2026-W49', '1.0.3', 'android', 'UA', '2026-12'",
        fifty
      ),
      fill(
        "quarantine",
        "day, received_at, reason, detail, schema, version, build, platform, size, body",
        "'2026-12-04', 0, 'unknown-name', 'x', '1-0-0', '1.0.3', 31, 'android', 10, value",
        bodies
      ),
      fill(
        "issue_players",
        "raw, player, month",
        `${pick("raw")}, ${pick("player")}, '2026-12'`,
        pairs
      )
    ].join(";\n")
  );
  test.alive();
  at("2026-12-05T10:05:00Z");
  return test;
}

/** Every step of one pass with the state it ran in. */
async function pass(test: Bench): Promise<(StepOutcome & { state: string })[]> {
  const outcomes: (StepOutcome & { state: string })[] = [];
  for (let index = 0; index < 30; index += 1) {
    const cursor = await cursorOf(test.game);
    const state = cursor?.state ?? "idle";
    const outcome = await step(test);
    if (outcome.kind !== "work") return outcomes;
    outcomes.push({ ...outcome, state });
  }
  throw new Error("the pass did not end");
}

/** The rows read by the steps of one state. */
function readIn(outcomes: readonly (StepOutcome & { state: string })[], state: string): number[] {
  return outcomes.filter(outcome => outcome.state === state).map(outcome => outcome.read);
}

/** The sum of a list. */
function sum(list: number[]): number {
  return list.reduce((total, value) => total + value, 0);
}

/** The rows read by the walking steps and by the ending steps of one pass. */
function reads(outcomes: readonly (StepOutcome & { state: string })[]) {
  return { walking: sum(readIn(outcomes, "walking")), ending: sum(readIn(outcomes, "ending")) };
}

describe("forget: read bounds", { timeout: 60_000 }, () => {
  // Catches a listing that scans `player_days` (or reads it once per id and day twice), and a
  // walking step that reads past its range.
  it("forget: listing for 50 ids reads 127 rows, and one walking step reads the packets and day rows it deletes plus one scan of the pending ids for each statement that names them (429, 427, 275 rows for 50 ids)", async () => {
    const test = await fiftyBench();
    for (const player of fifty) await forget(test, player);
    const outcomes = await pass(test);
    const listing = readIn(outcomes, "listing");
    expect(listing).toEqual([127]);
    // Each walking step deletes the 50 packets of its day (one id range) and their 50 player_days
    // rows, and each of its statements that name `forget WHERE pass = 1` scans the 50 forget rows:
    // more than the ids of its range plus the cursor (a departure, see the report). A single id
    // over the same ranges reads 249 in its three walking steps (the third title).
    expect(readIn(outcomes, "walking")).toEqual([429, 427, 275]);
  });

  // Catches an ending slice whose reads grow past the tables it must scan once (quarantine, issue
  // pairs) and the point lookups of its ids.
  it("forget: an ending slice reads at most the measured rows", async () => {
    const test = await fiftyBench();
    for (const player of fifty) await forget(test, player);
    // 2312: the 33-day put-back probe of `player_days` for each of the 50 ids is 1650 of it; the
    // two gated deletes of `player_calendar` (an empty table here) 69.
    expect(readIn(await pass(test), "ending")).toEqual([2312]);
  });

  // Catches a sweep that walks the packets once per id: a flood of requests would then outrun any
  // read allowance.
  it("forget: one pass for 50 pending ids reads no more packets and quarantine rows than one pass for a single id active on the same days", async () => {
    // Each bench is made after the pass before it ends: they share one local database.
    const one = await fiftyBench();
    await forget(one, fifty[0] ?? "");
    expect(reads(await pass(one))).toEqual({ walking: 249, ending: 164 });
    // 50 pending ids of which only the first has packets: the walk reads the same packets as for
    // the single id; only the scan of the 50 forget rows by each statement is added. A walk per id
    // would multiply the walking reads by 50.
    const pending = await fiftyBench();
    await forget(pending, fifty[0] ?? "");
    const others = Array.from({ length: 49 }, (_, index) =>
      `N${String(index).padStart(2, "0")}`.padEnd(22, "x")
    );
    await pending.game
      .prepare(
        `INSERT INTO forget (player, day, pass) VALUES ${others.map(() => "(?, '2026-12-05', 0)").join(", ")}`
      )
      .bind(...others)
      .run();
    // walking 788 = 249 + 539: each of the 11 statements of the three walking steps that name
    // `forget WHERE pass = 1` scans its 49 more rows once. ending 2214: the 33-day put-back probe
    // of the 50 ids is 1650 of it, the two gated deletes of `player_calendar` 69; quarantine is
    // read once either way.
    expect(reads(await pass(pending))).toEqual({ walking: 788, ending: 2214 });
    const many = await fiftyBench();
    for (const player of fifty) await forget(many, player);
    // The 50 active ids delete 150 packets and 150 player_days rows: the rest of the difference.
    expect(reads(await pass(many))).toEqual({ walking: 1131, ending: 2312 });
  });
});

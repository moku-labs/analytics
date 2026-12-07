// `issues.get` reads a bounded slice of an issue's life (owner's numbers, 2026-12-07): the days of
// the last 90 days ending today, the top 20 phones and the top 20 screens by packets. The SQL runs
// against a real D1; the clock is 2026-12-07 UTC.
import { beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../../calendar";
import { tracked } from "./calls-bench";
import { at, type Bench, bench, project } from "./harness";
import { reader } from "./read-bench";

const today = "2026-12-07";

/** One `issue_days` row: a day, a phone, a screen and its packets. */
type Cell = { day: string; device: string; screen: string; count: number };

/** A bench with one issue (id 1) and these rows of its life. */
async function withIssue(cells: Cell[]): Promise<Bench> {
  const test = await bench();
  await test.game.batch([
    test.game.prepare(
      "INSERT INTO issues (issue, fingerprint, type, message, frame, first_day, last_day, first_version, last_version, sessions, status, players) VALUES (1, 'f-1', 'TypeError', 'm', 'board.ts:1', '2026-01-01', '2026-12-07', '1.0.3', '1.0.3', 5, 'open', 1)"
    ),
    ...cells.map(cell =>
      test.game
        .prepare(
          "INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (1, ?, '1.0.3', 'android', ?, ?, ?)"
        )
        .bind(cell.day, cell.device, cell.screen, cell.count)
    )
  ]);
  return test;
}

/** `issues.get` of issue 1, through the real read API. */
async function view(test: Bench) {
  const answer = await test.app.analytics.read.issues.get(test.env, reader, {
    project,
    issue: "1"
  });
  if (!answer.ok) throw new Error(`expected an issue, got ${answer.status}`);
  return answer.value;
}

/** The D1 calls one `issues.get` of issue 1 makes. */
async function callsOf(test: Bench): Promise<number> {
  const { env, log } = tracked(test.env);
  await test.app.analytics.read.issues.get(env, reader, { project, issue: "1" });
  return log.calls;
}

/** The name with its number, `SM-07`. */
function named(prefix: string, number: number): string {
  return `${prefix}-${String(number).padStart(2, "0")}`;
}

/** 25 numbers, 1 to 25. */
const twentyFive = Array.from({ length: 25 }, (_, index) => index + 1);

describe("issues.get bounds", { timeout: 30_000 }, () => {
  beforeEach(() => {
    at(`${today}T10:00:00Z`);
  });

  // Catches a phones list with no LIMIT (25 come back), one cut by name instead of by packets, and
  // a tie at the cut not broken by the name.
  it("lists the 20 phones with the most packets, a tie going to the smaller name", async () => {
    const test = await withIssue(
      twentyFive.map(number => ({
        day: today,
        device: named("SM", number),
        screen: "board",
        count: number
      }))
    );
    const { phones } = await view(test);
    expect(phones).toHaveLength(20);
    expect(phones[0]).toEqual({ device: "SM-25", count: 25 });
    expect(phones.at(-1)).toEqual({ device: "SM-06", count: 6 });

    // 22 phones with the same packets: the 20 with the smaller names.
    const tied = await withIssue(
      Array.from({ length: 22 }, (_, index) => ({
        day: today,
        device: named("TD", 22 - index),
        screen: "board",
        count: 3
      }))
    );
    const { phones: tiedPhones } = await view(tied);
    expect(tiedPhones.map(row => row.device)).toEqual(
      Array.from({ length: 20 }, (_, index) => named("TD", index + 1))
    );
  });

  // Catches a screens list with no LIMIT, one cut by name instead of by packets, and a top screen
  // lost by the cut.
  it("lists the 20 screens with the most packets, and the top screen is the first of them", async () => {
    const test = await withIssue(
      twentyFive.map(number => ({
        day: today,
        device: "SM-A1",
        screen: named("screen", number),
        count: number
      }))
    );
    const { screens, screen } = await view(test);
    expect(screens).toHaveLength(20);
    expect(screens[0]).toEqual({ screen: "screen-25", count: 25 });
    expect(screens.at(-1)).toEqual({ screen: "screen-06", count: 6 });
    expect(screen).toBe("screen-25");
  });

  // Catches the top screen cut out by the LIMIT of 20: 25 screens tie on packets, the list goes by
  // name, and the one seen last has the largest name, so it falls outside the 20 listed.
  it("the top screen of a tie at the cut is found though it is not among the 20 listed", async () => {
    const test = await withIssue(
      twentyFive.map(number => ({
        day: number === 25 ? "2026-12-06" : "2026-12-01",
        device: "SM-A1",
        screen: named("screen", number),
        count: 2
      }))
    );
    const { screens, screen } = await view(test);
    expect(screens.map(row => row.screen)).toEqual(
      Array.from({ length: 20 }, (_, index) => named("screen", index + 1))
    );
    expect(screen).toBe("screen-25");

    // The same tie on the day: the smaller name wins, and an empty screen with more packets never.
    const flat = await withIssue([
      ...twentyFive.map(number => ({
        day: today,
        device: "SM-A1",
        screen: named("screen", number),
        count: 2
      })),
      { day: today, device: "SM-A1", screen: "", count: 9 }
    ]);
    const { screen: flatScreen } = await view(flat);
    expect(flatScreen).toBe("screen-01");
  });

  // Catches a range with no start (every day of the life is returned and counted), one that starts a
  // day late or early, and one with no end (a day after today is returned).
  it("reads the 90 days ending today: older days are not returned and count in no list", async () => {
    const first = addDays(today, -89);
    const test = await withIssue([
      { day: first, device: "SM-A1", screen: "board", count: 1 },
      { day: today, device: "SM-A1", screen: "board", count: 1 },
      // The 91st day back, and a day to come: neither is read.
      { day: addDays(today, -90), device: "OLD-PHONE", screen: "old", count: 50 },
      { day: addDays(today, 1), device: "NEW-PHONE", screen: "new", count: 50 }
    ]);
    const answer = await view(test);
    expect(answer.days).toEqual([
      { day: first, count: 1 },
      { day: today, count: 1 }
    ]);
    expect(answer.phones).toEqual([{ device: "SM-A1", count: 2 }]);
    expect(answer.screens).toEqual([{ screen: "board", count: 2 }]);
    expect(answer.screen).toBe("board");
  });

  // Catches an extra D1 call for the bounds (a second batch, or one read for the top screen): the
  // calls of an issue with 25 phones and 25 screens equal those of an issue with one row.
  it("makes the same D1 calls for a large issue as for a small one", async () => {
    const big = await withIssue(
      twentyFive.map(number => ({
        day: today,
        device: named("SM", number),
        screen: named("screen", number),
        count: 2
      }))
    );
    const small = await withIssue([{ day: today, device: "SM-A1", screen: "board", count: 2 }]);
    expect(await callsOf(big)).toBe(await callsOf(small));
  });
});

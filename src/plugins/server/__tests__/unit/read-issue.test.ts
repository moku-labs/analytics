/* oxlint-disable unicorn/no-null -- `screen: null` is the wire value of an issue with no screen */
// `issues.get` over canned rows: which statements its batch holds, and the screen it picks from the
// rows of the `screens` statement. The SQL itself is run by `lists.test.ts` against a real D1.
import { describe, expect, it } from "vitest";
import type { ReadScope } from "../../read/guard";
import { getIssue } from "../../read/issues";

type ScreenRow = { screen: string; count: number; last: string };

/** The server clock of the tests: 2026-12-07 UTC. */
const now = Date.UTC(2026, 11, 7, 10);

const issue = {
  issue: 41,
  type: "TypeError",
  message: "m",
  frame: "board.ts:1",
  file: null,
  line: null,
  mapped: 0,
  first_day: "2026-12-01",
  last_day: "2026-12-05",
  first_version: "1.0.3",
  last_version: "1.0.3",
  sessions: 5,
  status: "open",
  sample_packet: null,
  sample_index: null,
  players: 3,
  estimated: 0
};

/** A statement that remembers its SQL. */
function prepare(sql: string) {
  const statement = { sql, bind: () => statement };
  return statement;
}

/** A database that answers the batch of `getIssue`: the SQL of each statement goes onto `seen`. */
function fakeScope(screens: ScreenRow[], seen: string[] = []): ReadScope {
  const answers: [RegExp, unknown[]][] = [
    [/FROM issues i/, [issue]],
    [/GROUP BY day/, [{ day: "2026-12-04", count: 5 }]],
    [/GROUP BY device/, [{ device: "SM-A1", count: 5 }]],
    [/GROUP BY screen/, screens]
  ];
  const batch = async (statements: { sql: string }[]) => {
    seen.push(...statements.map(statement => statement.sql));
    return statements.map(({ sql }) => ({
      results: answers.find(([pattern]) => pattern.test(sql))?.[1] ?? []
    }));
  };
  return { database: { prepare, batch } as unknown as D1Database } as ReadScope;
}

/** The screen `issues.get` answers with, over these rows of its `screens` statement. */
async function pick(...screens: ScreenRow[]) {
  const answer = await getIssue("41", fakeScope(screens), now);
  if (!answer.ok) throw new Error("expected an issue");
  return answer.value.screen;
}

describe("issues.get", () => {
  // Catches a statement that scans the issue's days again for the top screen: the days, the phones
  // and the screens each read `issue_days` once, and the screens carry nothing but their count.
  it("scans the days of the issue three times, and the screens list carries no extra field", async () => {
    const seen: string[] = [];
    const answer = await getIssue(
      "41",
      fakeScope([{ screen: "shop", count: 5, last: "2026-12-04" }], seen),
      now
    );
    expect(seen.filter(sql => sql.includes("FROM issue_days"))).toHaveLength(3);
    expect(answer.ok && answer.value.screens).toEqual([{ screen: "shop", count: 5 }]);
  });

  // Catches a top screen picked by the wrong rule: the fewest packets, the earliest seen, the larger
  // name, or an empty screen that wins by its count.
  it("the top screen has the most packets, then the last seen, then the smaller name; an empty one never wins", async () => {
    // More packets beat a later day.
    expect(
      await pick(
        { screen: "shop", count: 5, last: "2026-12-01" },
        { screen: "board", count: 3, last: "2026-12-05" }
      )
    ).toBe("shop");
    // A tie on packets goes to the screen seen last, though its name is the larger.
    expect(
      await pick(
        { screen: "board", count: 2, last: "2026-12-03" },
        { screen: "shop", count: 2, last: "2026-12-05" }
      )
    ).toBe("shop");
    // A tie on both goes to the smaller name (the rows come ordered by packets, then name).
    expect(
      await pick(
        { screen: "alpha", count: 2, last: "2026-12-04" },
        { screen: "zeta", count: 2, last: "2026-12-04" }
      )
    ).toBe("alpha");
    // An empty screen never wins, and an issue with only an empty screen has none.
    expect(
      await pick(
        { screen: "", count: 9, last: "2026-12-04" },
        { screen: "board", count: 1, last: "2026-12-04" }
      )
    ).toBe("board");
    expect(await pick({ screen: "", count: 3, last: "2026-12-04" })).toBeNull();
    expect(await pick()).toBeNull();
  });
});

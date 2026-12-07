// `issues.list` and `audit.list` (stage 6): pages of 100 rows with a cursor, and what each filter
// keeps. Both are called through the read routes and the fake guard of `harness.ts`.
import { describe, expect, it } from "vitest";
import { tracked } from "./calls-bench";
import { at, bench, project } from "./harness";
import { bodyOf, reader, readHttp, statusOf } from "./read-bench";

const game = `/v1/read/projects/${project}`;
const range = { from: "2026-12-03", to: "2026-12-05" };

/** One issue as a test inserts it. */
type Seed = {
  issue: number;
  first: string;
  last: string;
  sessions: number;
  status?: string;
  players?: number;
  version?: string;
  platform?: string;
  day?: string;
};

/** The SQL of one `issues` row. */
function issueStatement(test: Awaited<ReturnType<typeof bench>>, seed: Seed) {
  return test.game.prepare(
    `INSERT INTO issues (issue, fingerprint, type, message, frame, first_day, last_day, first_version, last_version, sessions, status, players) VALUES (${seed.issue}, 'f-${seed.issue}', 'TypeError', 'm-${seed.issue}', 'board.ts:1', '${seed.first}', '${seed.last}', '1.0.3', '1.0.3', ${seed.sessions}, '${seed.status ?? "open"}', ${seed.players ?? 1})`
  );
}

/** The SQL of one issue and its one `issue_days` row. */
function seedStatements(test: Awaited<ReturnType<typeof bench>>, seeds: Seed[]) {
  return seeds.flatMap(seed => [
    issueStatement(test, seed),
    test.game.prepare(
      `INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (${seed.issue}, '${seed.day ?? "2026-12-04"}', '${seed.version ?? "1.0.3"}', '${seed.platform ?? "android"}', 'SM-A266B', 'board', 2)`
    )
  ]);
}

/** One `issue_days` row of the screen tests: an issue, a day, a screen and its packets. */
type Cell = {
  issue: number;
  day: string;
  screen: string;
  count: number;
  version?: string;
  device?: string;
};

/** The issues of the screen tests, one `issues` row and their `issue_days` rows. */
function screenStatements(test: Awaited<ReturnType<typeof bench>>, cells: Cell[]) {
  const issues = [...new Set(cells.map(cell => cell.issue))].map(issue =>
    issueStatement(test, { issue, first: "2026-11-20", last: "2026-12-05", sessions: 5 })
  );
  const days = cells.map(cell =>
    test.game
      .prepare(
        "INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (?, ?, ?, 'android', ?, ?, ?)"
      )
      .bind(
        cell.issue,
        cell.day,
        cell.version ?? "1.0.3",
        cell.device ?? "SM-A266B",
        cell.screen,
        cell.count
      )
  );
  return [...issues, ...days];
}

/** Eight issues, each a rule of `IssueRow.screen`; the range of the tests is 12-03 to 12-05. */
const screenCells: Cell[] = [
  // The most packets: shop 5 against board 3.
  { issue: 1, day: "2026-12-04", screen: "board", count: 3 },
  { issue: 1, day: "2026-12-04", screen: "shop", count: 5 },
  // A tie on packets: the screen seen last.
  { issue: 2, day: "2026-12-03", screen: "board", count: 2 },
  { issue: 2, day: "2026-12-05", screen: "shop", count: 2 },
  // A tie on packets and on the day: the smaller name.
  { issue: 3, day: "2026-12-04", screen: "zeta", count: 2 },
  { issue: 3, day: "2026-12-04", screen: "alpha", count: 2 },
  // An empty screen never wins, however many packets it holds.
  { issue: 4, day: "2026-12-04", screen: "", count: 9 },
  { issue: 4, day: "2026-12-04", screen: "board", count: 1 },
  // Only an empty screen: none.
  { issue: 5, day: "2026-12-04", screen: "", count: 3 },
  // Days outside the range are not read by the list: shop has 50 on 11-20, board 1 inside.
  { issue: 6, day: "2026-12-04", screen: "board", count: 1 },
  { issue: 6, day: "2026-11-20", screen: "shop", count: 50 },
  // The rows of a screen add up (two phones, 2 + 2) against one row of 3.
  { issue: 7, day: "2026-12-04", screen: "board", count: 2, device: "SM-A1" },
  { issue: 7, day: "2026-12-04", screen: "board", count: 2, device: "SM-B2" },
  { issue: 7, day: "2026-12-04", screen: "shop", count: 3 },
  // The version filter of the list narrows the rows the screen is read from.
  { issue: 8, day: "2026-12-04", screen: "board", count: 4, version: "1.0.2" },
  { issue: 8, day: "2026-12-04", screen: "shop", count: 3, version: "1.0.3" }
];

/** The screen of each issue of a list answer, by id. */
function screensOf(body: unknown): Record<string, string | null> {
  const page = body as { rows: { id: string; screen: string | null }[] };
  return Object.fromEntries(page.rows.map(row => [row.id, row.screen]));
}

/** The ids of a page, in the order they came. */
function idsOf(body: unknown): string[] {
  return (body as { rows: { id: string }[] }).rows.map(row => row.id);
}

/** 150 issues whose sort keys repeat, so the id has to break ties. */
function crowd(): Seed[] {
  return Array.from({ length: 150 }, (_, index) => {
    const issue = index + 1;
    const first = `2026-11-${String((issue % 9) + 10).padStart(2, "0")}`;
    const last = `2026-12-${String((issue % 5) + 1).padStart(2, "0")}`;
    return { issue, first, last, sessions: (issue * 7) % 40 };
  });
}

describe("issues.list", { timeout: 30_000 }, () => {
  // Catches a cursor that skips or repeats a row (keys repeat, so the id is the tie-break), a page
  // that is not 100 rows, and a sort that walks the wrong column.
  it("pages 100 rows a call in each sort order, every issue once", async () => {
    const test = await bench();
    const seeds = crowd();
    await test.game.batch(seedStatements(test, seeds));
    const keyOf = {
      last: (seed: Seed) => seed.last,
      first: (seed: Seed) => seed.first,
      sessions: (seed: Seed) => String(seed.sessions).padStart(4, "0")
    };
    for (const sort of ["last", "first", "sessions"] as const) {
      const expected = seeds
        .toSorted((a, b) => keyOf[sort](b).localeCompare(keyOf[sort](a)) || b.issue - a.issue)
        .map(seed => String(seed.issue));
      const first = await readHttp(test, "read", `${game}/issues`, { range, sort });
      expect(first.status).toBe(200);
      const page = first.body as { rows: unknown[]; more: boolean; cursor?: string };
      expect(page.rows).toHaveLength(100);
      expect(page.more).toBe(true);
      const second = await readHttp(test, "read", `${game}/issues`, {
        range,
        sort,
        cursor: page.cursor
      });
      const rest = second.body as { rows: unknown[]; more: boolean; cursor?: string };
      expect(rest.rows).toHaveLength(50);
      expect(rest.more).toBe(false);
      expect(rest).not.toHaveProperty("cursor");
      expect([...idsOf(first.body), ...idsOf(second.body)], sort).toEqual(expected);
    }
  });

  // Catches a filter that is dropped: a day outside the range, an ignored issue, a version, a
  // platform, a status list, and a cursor that is not of the sort.
  it("keeps the issues seen in the range, leaves ignored ones out unless named, and refuses a bad cursor or an unknown filter", async () => {
    const test = await bench();
    await test.game.batch(
      seedStatements(test, [
        { issue: 1, first: "2026-12-04", last: "2026-12-04", sessions: 5 },
        { issue: 2, first: "2026-12-04", last: "2026-12-04", sessions: 5, day: "2026-11-20" },
        { issue: 3, first: "2026-12-04", last: "2026-12-04", sessions: 5, status: "ignored" },
        { issue: 4, first: "2026-12-04", last: "2026-12-04", sessions: 5, version: "1.0.2" },
        { issue: 5, first: "2026-12-04", last: "2026-12-04", sessions: 5, platform: "ios" },
        { issue: 6, first: "2026-12-04", last: "2026-12-04", sessions: 5, status: "returned" }
      ])
    );
    const call = (body: object) =>
      readHttp(test, "read", `${game}/issues`, { range, sort: "last", ...body });
    expect(idsOf(await bodyOf(call({}))).toSorted()).toEqual(["1", "4", "5", "6"]);
    expect(idsOf(await bodyOf(call({ status: ["ignored"] })))).toEqual(["3"]);
    expect(idsOf(await bodyOf(call({ status: ["returned", "open"] }))).toSorted()).toEqual([
      "1",
      "4",
      "5",
      "6"
    ]);
    expect(idsOf(await bodyOf(call({ filters: { version: "1.0.2" } })))).toEqual(["4"]);
    expect(idsOf(await bodyOf(call({ filters: { platform: ["ios"] } })))).toEqual(["5"]);
    const none = await call({ range: { from: "2026-12-05", to: "2026-12-05" } });
    expect(none.body).toEqual({ estimated: false, rows: [], more: false });
    expect(await statusOf(call({ cursor: "2026-12-04" }))).toBe(400);
    expect(await statusOf(call({ cursor: "x:1" }))).toBe(400);
    expect(await statusOf(call({ filters: { country: "UA" } }))).toBe(400);
    expect(await statusOf(call({ sort: "newest" }))).toBe(400);
  });

  // Catches a count past the cap that shows more than 1 000, a cap that is not flagged, and a list
  // and a get that disagree.
  it("issues.list and issues.get carry players and playersCapped at 1 000", async () => {
    const test = await bench();
    await test.game.batch(
      seedStatements(test, [
        { issue: 1, first: "2026-12-04", last: "2026-12-04", sessions: 5, players: 999 },
        { issue: 2, first: "2026-12-04", last: "2026-12-04", sessions: 5, players: 1000 },
        { issue: 3, first: "2026-12-04", last: "2026-12-04", sessions: 5, players: 1200 }
      ])
    );
    const listed = await readHttp(test, "read", `${game}/issues`, { range, sort: "last" });
    const rows = (
      listed.body as { rows: { id: string; players: number; playersCapped: boolean }[] }
    ).rows;
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    expect(byId["1"]).toMatchObject({ players: 999, playersCapped: false });
    expect(byId["2"]).toMatchObject({ players: 1000, playersCapped: true });
    expect(byId["3"]).toMatchObject({ players: 1000, playersCapped: true });
    for (const id of ["1", "2", "3"]) {
      const got = await readHttp(test, "read", `${game}/issues/${id}`);
      expect(got.body).toMatchObject({
        players: byId[id]?.players,
        playersCapped: byId[id]?.playersCapped
      });
    }
  });

  // Catches a screen taken from the wrong rows or in the wrong order: the largest single row
  // instead of the sum of a screen, a tie broken by the first seen or by the larger name, an empty
  // screen shown first, a day outside the range counted, and a filter the screen ignores.
  it("each row carries its screen: most packets in the range and filters; a tie goes to the screen seen last, then the smaller name; an empty screen never wins; none is null", async () => {
    const test = await bench();
    await test.game.batch(screenStatements(test, screenCells));
    const listed = await readHttp(test, "read", `${game}/issues`, { range, sort: "last" });
    expect(screensOf(listed.body)).toEqual({
      "1": "shop",
      "2": "shop",
      "3": "alpha",
      "4": "board",
      // oxlint-disable-next-line unicorn/no-null -- `null` is the wire value of a row with no screen
      "5": null,
      "6": "board",
      "7": "board",
      "8": "board"
    });
    const narrowed = await readHttp(test, "read", `${game}/issues`, {
      range,
      sort: "last",
      filters: { version: "1.0.3" }
    });
    expect(screensOf(narrowed.body)["8"]).toBe("shop");
  });

  // Catches `issues.get` taking its screen over a range (it has none: the 90 days ending today)
  // or by another rule than the list, and a list that adds a D1 call for each row instead of
  // reading the screens in the batch it already runs.
  it("issues.get gives the screen over the last 90 days by the same rule, and a page of eight rows makes the calls of a page of one", async () => {
    at("2026-12-07T10:00:00Z");
    const test = await bench();
    await test.game.batch(screenStatements(test, screenCells));
    const life = async (issue: number) => {
      const got = await readHttp(test, "read", `${game}/issues/${issue}`);
      return (got.body as { screen: string | null }).screen;
    };
    // 6: shop 50 on 11-20 against board 1 in the range; 2: the tie by the day seen last; 3: the tie
    // by name; 7: two rows of board (2 + 2) against one of shop (3); 4: an empty one with 9.
    const found: (string | null)[] = [];
    for (const issue of [6, 2, 3, 7, 1, 4]) found.push(await life(issue));
    expect(found).toEqual(["shop", "shop", "alpha", "board", "shop", "board"]);
    // oxlint-disable-next-line unicorn/no-null -- `null` is the wire value of an issue with no screen
    expect(await life(5)).toBeNull();

    const list = async () => {
      const { env, log } = tracked(test.env);
      const answer = await test.app.analytics.read.issues.list(env, reader, {
        project,
        range,
        sort: "last"
      });
      return { calls: log.calls, rows: answer.ok ? answer.value.rows.length : 0 };
    };
    await list();
    const all = await list();
    expect(all.rows).toBe(8);
    await test.game.batch([test.game.prepare("DELETE FROM issue_days WHERE issue > 1")]);
    const single = await list();
    expect(single.rows).toBe(1);
    expect(all.calls).toBe(single.calls);
  });
});

/** 250 rows of two actors over two days, ids in the order of their time. */
async function seedAudit(test: Awaited<ReturnType<typeof bench>>): Promise<void> {
  const statements = Array.from({ length: 250 }, (_, index) => {
    const actor = index % 5 === 0 ? "ben@example.com" : "seed@example.com";
    const at = Date.parse("2026-12-04T00:00:00Z") + index * 600_000;
    return test.shared
      .prepare(
        `INSERT INTO audit (at, actor, role, method, project, detail) VALUES (${at}, '${actor}', 'read', 'metrics.query', '${index % 2 === 0 ? project : ""}', '{"n":${index}}')`
      )
      .bind();
  });
  await test.shared.batch(statements);
}

describe("audit.list", { timeout: 30_000 }, () => {
  // Catches a page that is not 100 rows, a cursor that repeats or skips a row, an order that is
  // not newest first, and an actor, project or range filter that is dropped.
  it("pages 100 rows a call newest first and keeps the actor, project and range asked for", async () => {
    const test = await bench();
    await seedAudit(test);
    const call = (body: object) =>
      readHttp(test, "admin", "/v1/read/audit", {
        range: { from: "2026-12-04", to: "2026-12-05" },
        actor: "seed@example.com",
        ...body
      });
    type Answer = { rows: { at: number; detail: { n: number } }[]; more: boolean; cursor?: string };
    const first = (await bodyOf(call({}))) as Answer;
    expect(first.rows).toHaveLength(100);
    expect(first.more).toBe(true);
    const second = (await bodyOf(call({ cursor: first.cursor }))) as Answer;
    expect(second.rows).toHaveLength(100);
    expect(second.more).toBe(false);
    const numbers = [...first.rows, ...second.rows].map(row => row.detail.n);
    const expected = Array.from({ length: 250 }, (_, index) => index)
      .filter(index => index % 5 !== 0)
      .toReversed();
    expect(numbers).toEqual(expected);
    // 250 rows, 50 of them ben's: 200 of seed's, so the second page is exactly full and ends.
    const mine = (await bodyOf(call({ project }))) as Answer;
    expect(mine.rows.every(row => row.detail.n % 2 === 0)).toBe(true);
    // The range: 10 minutes a row from 2026-12-04 00:00, so 2026-12-04 holds the first 144 rows, 115 of seed's.
    const oneDay = (await bodyOf(
      call({ range: { from: "2026-12-04", to: "2026-12-04" } })
    )) as Answer;
    const days = (await bodyOf(
      call({ range: { from: "2026-12-05", to: "2026-12-05" } })
    )) as Answer;
    expect(oneDay.rows.at(0)?.detail.n).toBe(143);
    expect(oneDay.rows).toHaveLength(100);
    expect(oneDay.more).toBe(true);
    expect(days.rows.at(0)?.detail.n).toBe(249);
    expect(days.rows.at(-1)?.detail.n).toBe(144);
    expect(await statusOf(call({ cursor: "12x" }))).toBe(400);
  });
});

// `issues.list` and `audit.list` (stage 6): pages of 100 rows with a cursor, and what each filter
// keeps. Both are called through the read routes and the fake guard of `harness.ts`.
import { describe, expect, it } from "vitest";
import { bench, project } from "./harness";
import { bodyOf, readHttp, statusOf } from "./read-bench";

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

/** The SQL of one issue and its one `issue_days` row. */
function seedStatements(test: Awaited<ReturnType<typeof bench>>, seeds: Seed[]) {
  return seeds.flatMap(seed => [
    test.game.prepare(
      `INSERT INTO issues (issue, fingerprint, type, message, frame, first_day, last_day, first_version, last_version, sessions, status, players) VALUES (${seed.issue}, 'f-${seed.issue}', 'TypeError', 'm-${seed.issue}', 'board.ts:1', '${seed.first}', '${seed.last}', '1.0.3', '1.0.3', ${seed.sessions}, '${seed.status ?? "open"}', ${seed.players ?? 1})`
    ),
    test.game.prepare(
      `INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (${seed.issue}, '${seed.day ?? "2026-12-04"}', '${seed.version ?? "1.0.3"}', '${seed.platform ?? "android"}', 'SM-A266B', 'board', 2)`
    )
  ]);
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

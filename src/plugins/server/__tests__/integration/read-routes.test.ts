/* oxlint-disable unicorn/no-null -- `playersWhy: null` is the wire value under test */
// The read API over HTTP (stage 6): every route of contract 03 as changed by 07, 08, 09 and 10,
// through the app's router and the fake guard of `harness.ts`, on the read fixture. Each test calls
// its route as each of the three roles: a role the table refuses is `403` `forbidden`, an allowed
// one gets the status and the shape of contract 10; every call leaves one audit row.
import { describe, expect, it } from "vitest";
import { defineSchema, schemaData } from "../../../../protocol";
import type { ReadMethod } from "../../read/roles";
import { mayCall } from "../../read/roles";
import type { Role } from "../../types";
import { errorRecord } from "./errors-kit";
import { type Bench, packet, playerA, project, projectKey, record, send } from "./harness";
import { auditRows, fixturePlayers, keysOf, P1, P2, readBench, readHttp } from "./read-bench";

const game = `/v1/read/projects/${project}`;
const day4 = { from: "2026-12-04", to: "2026-12-04" };
const threeDays = { from: "2026-12-03", to: "2026-12-05" };
const done = { done: true };

/** One route under test. */
type Case = {
  method: ReadMethod;
  route: string;
  /** The `POST` body; none for a `GET`. */
  body?: unknown;
  /** Work before the calls. */
  prepare?: (test: Bench) => Promise<void>;
  /** Checks the `200` body of an allowed role. */
  check: (body: unknown, role: Role) => void;
};

/** An issue of the fixture day 2026-12-04, with its days. */
async function insertIssue(test: Bench): Promise<void> {
  await test.game.batch([
    test.game.prepare(
      "INSERT INTO issues (issue, fingerprint, type, message, frame, first_day, last_day, first_version, last_version, sessions, players) VALUES (1, 'f-1', 'TypeError', 'x is undefined', 'board.ts:88', '2026-12-04', '2026-12-04', '1.0.3', '1.0.3', 2, 2)"
    ),
    test.game.prepare(
      "INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (1, '2026-12-04', '1.0.3', 'android', 'SM-A266B', 'board', 2)"
    )
  ]);
}

const issueKeys = [
  "days",
  "estimated",
  "firstDay",
  "firstVersion",
  "frame",
  "id",
  "lastDay",
  "lastVersion",
  "mapped",
  "message",
  "phones",
  "players",
  "playersCapped",
  "screen",
  "screens",
  "sessions",
  "status",
  "type"
];

const cases: Case[] = [
  {
    method: "projects.list",
    route: "/v1/read/projects",
    check: body => {
      expect(Array.isArray(body)).toBe(true);
      const [entry] = body as Record<string, unknown>[];
      expect(keysOf(entry ?? {})).toEqual(["card", "id", "name", "status"]);
      expect(entry).toMatchObject({ id: project, name: "memory-missing", status: "active" });
    }
  },
  {
    method: "projects.get",
    route: game,
    check: (body, role) => {
      const view = body as Record<string, unknown>;
      const keys = [
        "apps",
        "budget",
        "control",
        "id",
        "limits",
        "name",
        "rawDays",
        "retention",
        "schemas",
        "status"
      ];
      expect(keysOf(view)).toEqual(role === "admin" ? [...keys, "keys"].toSorted() : keys);
      expect(view).toMatchObject({ id: project, schemas: ["1-0-0"], rawDays: 3 });
      expect(keysOf(view.control as object)).toEqual(["collect", "off", "only", "sample"]);
    }
  },
  {
    method: "projects.setControl",
    route: `${game}/control`,
    body: { control: { sample: 2 } },
    check: body => expect(body).toEqual(done)
  },
  {
    method: "projects.setBudget",
    route: `${game}/budget`,
    body: { budget: 30_000 },
    check: body => expect(body).toEqual(done)
  },
  {
    method: "projects.setRetention",
    route: `${game}/retention`,
    body: { retention: { hotDays: 20 } },
    check: body => expect(body).toEqual(done)
  },
  {
    method: "projects.rotateKey",
    route: `${game}/key`,
    body: {},
    check: body => {
      expect(keysOf(body as object)).toEqual(["key"]);
      expect((body as { key: string }).key).toMatch(/^[\w-]{43}$/);
    }
  },
  {
    method: "projects.retireKey",
    route: `${game}/key/retire`,
    body: { key: projectKey },
    prepare: async test => {
      const admin = { id: "admin@example.com", role: "admin" as const };
      await test.app.analytics.read.projects.rotateKey(test.env, admin, { project });
    },
    check: body => expect(body).toEqual(done)
  },
  {
    method: "projects.registerSchema",
    route: `${game}/schema`,
    body: {
      data: schemaData(
        defineSchema({ version: "1-1-0", game: "memory-missing", products: ["pack.small"] })
      )
    },
    check: body => expect(body).toEqual({ schema: "1-1-0" })
  },
  {
    method: "metrics.query",
    route: `${game}/metrics`,
    body: { metric: "players.active", range: day4 },
    check: body => {
      expect(keysOf(body as object)).toEqual(["detail", "estimated", "ignored", "metric", "rows"]);
      expect(body).toMatchObject({ metric: "players.active", rows: [{ day: "2026-12-04" }] });
    }
  },
  {
    method: "sessions.health",
    route: `${game}/sessions`,
    body: { range: day4, by: ["day"] },
    check: body => {
      expect(keysOf(body as object)).toEqual(["detail", "estimated", "ignored", "rows"]);
      expect(body).toMatchObject({ rows: [{ day: "2026-12-04", sessions: 8 }] });
    }
  },
  {
    method: "quality.summary",
    route: `${game}/quality`,
    body: { range: threeDays },
    check: body =>
      expect(keysOf(body as object)).toEqual([
        "approximate",
        "clock",
        "deletes",
        "dropped",
        "droppedBy",
        "packets",
        "quarantine",
        "receipts",
        "retention",
        "schemas"
      ])
  },
  {
    method: "quality.quarantine",
    route: `${game}/quarantine`,
    body: { range: threeDays },
    check: body => {
      const page = body as { rows: object[]; more: boolean };
      expect(page.more).toBe(false);
      expect(page.rows).toHaveLength(3);
      expect(keysOf(page.rows[0] ?? {})).toEqual([
        "body",
        "build",
        "day",
        "detail",
        "id",
        "platform",
        "reason",
        "schema",
        "size",
        "version"
      ]);
    }
  },
  {
    method: "issues.list",
    route: `${game}/issues`,
    body: { range: threeDays, sort: "last" },
    prepare: insertIssue,
    check: body => {
      expect(keysOf(body as object)).toEqual(["estimated", "more", "rows"]);
      const [row] = (body as { rows: Record<string, unknown>[] }).rows;
      expect(keysOf(row ?? {})).toEqual(
        issueKeys.filter(key => !["estimated", "phones", "screens"].includes(key))
      );
      expect(row).toMatchObject({
        id: "1",
        players: 2,
        screen: "board",
        days: [{ day: "2026-12-04", count: 2 }]
      });
    }
  },
  {
    method: "issues.get",
    route: `${game}/issues/1`,
    prepare: insertIssue,
    check: body => {
      expect(keysOf(body as object)).toEqual(issueKeys);
      expect(body).toMatchObject({
        id: "1",
        players: 2,
        playersCapped: false,
        estimated: false,
        screen: "board",
        days: [{ day: "2026-12-04", count: 2 }],
        phones: [{ device: "SM-A266B", count: 2 }],
        screens: [{ screen: "board", count: 2 }]
      });
    }
  },
  {
    method: "issues.setStatus",
    route: `${game}/issues/1/status`,
    body: { status: "fixed" },
    prepare: insertIssue,
    check: body => expect(body).toEqual(done)
  },
  {
    method: "records.search",
    route: `${game}/records`,
    body: { range: { from: "2026-12-05", to: "2026-12-05" } },
    prepare: async test => {
      const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
      const error = errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"]);
      await send(test, { ...packet("p-err", playerA), records: [start, error] });
    },
    check: body => {
      const page = body as { rows: Record<string, unknown>[]; more: boolean };
      expect(page.more).toBe(false);
      expect(page.rows).toHaveLength(1);
      // The row carries the time of its record (delta T4).
      expect(keysOf(page.rows[0] ?? {})).toEqual([
        "at",
        "atExact",
        "build",
        "commit",
        "day",
        "device",
        "held",
        "index",
        "issue",
        "packet",
        "receivedAt",
        "record",
        "sentAfter",
        "session",
        "version"
      ]);
      expect(page.rows[0]).toMatchObject({ packet: "p-err", record: { name: "error.exception" } });
    }
  },
  {
    method: "records.session",
    route: `${game}/packets/p-12`,
    check: body => {
      expect(body).toMatchObject({ packet: "p-12", schema: "1-0-0" });
      expect(keysOf(body as object)).not.toContain("player");
    }
  },
  {
    method: "records.get",
    route: `${game}/packets/p-12/records/0`,
    check: body => {
      expect(body).toMatchObject({
        packet: "p-12",
        index: 0,
        issue: null,
        record: { name: "session.start" },
        trail: []
      });
      expect(keysOf(body as object)).not.toContain("player");
    }
  },
  {
    method: "players.unique",
    route: `${game}/players/unique`,
    body: { from: "2026-12-03", to: "2026-12-05" },
    check: body => {
      expect(keysOf(body as object)).toEqual(["estimated", "rows"]);
      const [row] = (body as { rows: Record<string, unknown>[] }).rows;
      expect(keysOf(row ?? {})).toEqual(["players", "playersWhy"]);
    }
  },
  {
    method: "players.get",
    route: `${game}/players/get`,
    body: { id: P1 },
    check: body => {
      expect(keysOf(body as object)).toEqual([
        "calendar",
        "country",
        "days",
        "firstDay",
        "lastMonth",
        "platform",
        "version"
      ]);
      expect((body as { days: unknown[] }).days).toHaveLength(3);
    }
  },
  {
    method: "players.export",
    route: `${game}/players/export`,
    body: { id: P1 },
    check: body => {
      expect(keysOf(body as object)).toEqual([
        "calendar",
        "days",
        "issues",
        "more",
        "packets",
        "player"
      ]);
      expect(body).toMatchObject({ more: false, issues: [] });
      // P1's packets 1, 3, 11 and 12 of the fixture.
      expect((body as { packets: unknown[] }).packets).toHaveLength(4);
    }
  },
  {
    method: "players.history",
    route: `${game}/players/history`,
    body: { player: P1 },
    check: body => {
      expect(keysOf(body as object)).toEqual(["more", "range", "rows"]);
      expect(body).toMatchObject({ more: false, range: { from: "2026-12-03", to: "2026-12-05" } });
      // P1's records of the six history kinds in packets 1, 3, 11 and 12 of the fixture: 2 + 7 + 1 + 2.
      expect((body as { rows: unknown[] }).rows).toHaveLength(12);
    }
  },
  {
    method: "audit.list",
    route: "/v1/read/audit",
    body: { range: { from: "2026-12-05", to: "2026-12-05" } },
    check: body => {
      const page = body as { rows: Record<string, unknown>[]; more: boolean };
      expect(page.more).toBe(false);
      expect(keysOf(page.rows[0] ?? {})).toEqual([
        "actor",
        "at",
        "detail",
        "method",
        "project",
        "role"
      ]);
    }
  },
  {
    method: "players.delete",
    route: `${game}/players/delete`,
    body: { id: P2 },
    check: body =>
      expect(body).toEqual({
        // P2's packets 2, 4 and 13 of the fixture, and its three days.
        deleted: { packets: 3, quarantine: 0, days: 3, player: 1 },
        more: false
      })
  }
];

// Each test fills a fresh local D1 and runs the hourly and the nightly rollup.
describe("read routes", { timeout: 30_000 }, () => {
  // Catches a route that is missing or mis-pathed, a role the table refuses that gets through (or
  // an allowed one refused), a shape off contract 10, and a call that leaves no audit row.
  it.each(
    cases
  )("read route $method answers its status and shape for the roles the table allows, 403 for the others, and one audit row a call", async ({
    method,
    route,
    body,
    prepare,
    check
  }) => {
    const test = await readBench();
    if (prepare) await prepare(test);
    const roles: Role[] = ["read", "dev", "admin"];
    for (const role of roles) {
      const answer = await readHttp(test, role, route, body);
      if (mayCall(role, method)) {
        expect(answer.status, `${method} as ${role}`).toBe(200);
        check(answer.body, role);
      } else {
        expect(answer.status, `${method} as ${role}`).toBe(403);
        expect(answer.body).toEqual({ error: "forbidden" });
      }
    }
    const logged = await auditRows(test.shared);
    const audit = logged.filter(row => row.method === method);
    expect(audit.map(row => row.role)).toEqual(roles);
    for (const row of audit) {
      expect(row.project).toBe(
        method === "projects.list" || method === "audit.list" ? "" : project
      );
      const refused = !mayCall(row.role as Role, method);
      expect(row.detail.error === "forbidden").toBe(refused);
    }
  });

  // Catches an answer that echoes a player id: the packets of `records.*`, a quarantined body, an
  // issue sample, and the audit rows of the calls that did name one (they hold a hash).
  it("no answer but the three by-id methods holds a player id", async () => {
    const test = await readBench();
    const ids = [...fixturePlayers, playerA];
    const byId = new Set<ReadMethod>(["players.get", "players.export", "players.delete"]);
    const prepared = new Set<unknown>();
    for (const each of cases) {
      if (byId.has(each.method)) continue;
      if (each.prepare && !prepared.has(each.prepare)) {
        prepared.add(each.prepare);
        await each.prepare(test);
      }
      const answer = await readHttp(test, "admin", each.route, each.body);
      expect(answer.status, each.method).toBe(200);
      for (const id of ids) expect(answer.text, `${each.method} holds ${id}`).not.toContain(id);
    }
    // The by-id calls and the search that names an id: their answers may hold it, their audit rows
    // never.
    await readHttp(test, "dev", `${game}/players/get`, { id: P1 });
    await readHttp(test, "admin", `${game}/players/export`, { id: P1 });
    await readHttp(test, "admin", `${game}/records`, { range: threeDays, player: P1 });
    const audit = await readHttp(test, "admin", "/v1/read/audit", {
      range: { from: "2026-12-05", to: "2026-12-05" }
    });
    for (const id of ids) {
      expect(audit.text).not.toContain(id);
      expect(JSON.stringify(await auditRows(test.shared))).not.toContain(id);
    }
    expect(audit.text).toContain('"player":"');
  });

  // Catches a route without the guard: a request the guard refuses reaches no method.
  it("read routes: a request the guard refuses is 401 and leaves no audit row", async () => {
    const test = await readBench();
    const request = new Request(`https://analytics.test${game}/players/get`, {
      method: "POST",
      body: JSON.stringify({ id: P1 })
    });
    const response = await test.app.server.handle(request, test.env, test.exec);
    expect(response.status).toBe(401);
    expect(await auditRows(test.shared)).toEqual([]);
  });
});

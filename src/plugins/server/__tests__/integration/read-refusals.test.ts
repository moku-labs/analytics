// What the read API refuses on purpose (stage 6): a cursor that is not one, a write that would
// leave a project without a key, a schema with problems, an archive nobody built, and an audit
// row that cannot be written. Called through the read routes and the fake guard of `harness.ts`,
// on the read fixture (days 2026-12-03 to 2026-12-05 hold packets 1 to 13).
import { describe, expect, it } from "vitest";
import { at, bench, project, projectKey, rows } from "./harness";
import { bodyOf, loadRead, readHttp, statusOf } from "./read-bench";

const game = `/v1/read/projects/${project}`;
const threeDays = { from: "2026-12-03", to: "2026-12-05" };

/** A bench with the read fixture in the game database and the clock on 2026-12-05. */
async function fixtureBench() {
  const test = await bench();
  await loadRead(test.game);
  at("2026-12-05T10:00:00Z");
  return test;
}

/** The keys of the project as the shared database holds them. */
async function storedKeys(shared: D1Database): Promise<{ key: string; retiredAt?: string }[]> {
  const [row] = await rows<{ keys: string }>(
    shared,
    "SELECT keys FROM projects WHERE project = ?",
    project
  );
  return JSON.parse(row?.keys ?? "[]");
}

describe("records.search cursors", { timeout: 30_000 }, () => {
  // Catches a cursor that is read as a number whatever it holds ("1e3", "abc"), one at or below the
  // first id of the range (an empty window that reads as "no more"), and one past the end of the
  // range (a window of another range), each of which must be a 400 and not a page.
  it("a cursor must be digits inside (start, end] of the range's ids, else 400 bad-input", async () => {
    const test = await fixtureBench();
    const call = (cursor: string) =>
      readHttp(test, "admin", `${game}/records`, { range: threeDays, cursor });
    for (const cursor of ["abc", "1e3", "-5", "12345678901234567"]) {
      const answer = await call(cursor);
      expect([cursor, answer.status, answer.body]).toEqual([cursor, 400, { error: "bad-input" }]);
    }
    // The range holds ids 1 to 13, so its end is 14 and its start 1.
    for (const cursor of ["0", "1", "15"]) {
      const answer = await call(cursor);
      expect([cursor, answer.status, answer.body]).toEqual([cursor, 400, { error: "bad-input" }]);
    }
    for (const cursor of ["2", "14"]) {
      const answer = await call(cursor);
      expect([cursor, answer.status]).toEqual([cursor, 200]);
    }
  });

  // Catches a range with no held day that throws or answers a page for a cursor: with no cursor it
  // is an empty last page, with one the cursor cannot belong to it.
  it("a range with no packets is an empty page, and 400 when a cursor is given", async () => {
    const test = await fixtureBench();
    const empty = { from: "2026-11-01", to: "2026-11-02" };
    const first = await readHttp(test, "admin", `${game}/records`, { range: empty });
    expect([first.status, first.body]).toEqual([200, { rows: [], more: false }]);
    const second = await readHttp(test, "admin", `${game}/records`, { range: empty, cursor: "5" });
    expect([second.status, second.body]).toEqual([400, { error: "bad-input" }]);
  });
});

describe("quality.quarantine cursors", { timeout: 30_000 }, () => {
  // Catches a cursor taken for a day without a check: before the range, past its end or not a day
  // reads another range's rows (or nothing) instead of the 400 the contract names. The range's own
  // last day is a good cursor.
  it("a cursor that is not a day of the range is 400 bad-input", async () => {
    const test = await fixtureBench();
    const call = (cursor: string) =>
      readHttp(test, "admin", `${game}/quarantine`, { range: threeDays, cursor });
    for (const cursor of ["2026-12-06", "2026-12-02", "yesterday"]) {
      const answer = await call(cursor);
      expect([cursor, answer.status, answer.body]).toEqual([cursor, 400, { error: "bad-input" }]);
    }
    const good = await call("2026-12-05");
    expect(good.status).toBe(200);
    expect((good.body as { rows: unknown[] }).rows).toHaveLength(3);
  });
});

describe("projects set-methods refusals", { timeout: 30_000 }, () => {
  // Catches an archive switched on that no code serves: a project that then expects cold storage
  // keeps its rows nowhere. Nothing is written for the refused call.
  it("setRetention with archive: true is 400 archive-not-available and changes nothing", async () => {
    const test = await bench();
    const before = await readHttp(test, "admin", game);
    const answer = await readHttp(test, "admin", `${game}/retention`, {
      retention: { archive: true, hotDays: 7 }
    });
    expect([answer.status, answer.body]).toEqual([400, { error: "archive-not-available" }]);
    const after = await readHttp(test, "admin", game);
    expect((after.body as { retention: unknown }).retention).toEqual(
      (before.body as { retention: unknown }).retention
    );
    const ok = await readHttp(test, "admin", `${game}/retention`, {
      retention: { archive: false, hotDays: 7 }
    });
    expect(ok.status).toBe(200);
  });

  // Catches a retire that leaves a project with no active key (every game packet is refused from
  // then on), and a retire of a key the project never had that reads as done.
  it("retireKey of the last active key, or of an unknown key, is 400 and the keys stay", async () => {
    const test = await bench();
    const last = await readHttp(test, "admin", `${game}/key/retire`, { key: projectKey });
    expect([last.status, last.body]).toEqual([400, { error: "bad-input" }]);
    expect(await storedKeys(test.shared)).toEqual([{ key: projectKey, createdAt: "2026-11-01" }]);

    const rotated = await readHttp(test, "admin", `${game}/key`, {});
    expect(rotated.status).toBe(200);
    const unknown = await readHttp(test, "admin", `${game}/key/retire`, { key: "no-such-key" });
    expect([unknown.status, unknown.body]).toEqual([400, { error: "bad-input" }]);
    const keys = await storedKeys(test.shared);
    expect(keys).toHaveLength(2);
    expect(keys.some(entry => entry.retiredAt !== undefined)).toBe(false);

    // With two active keys the first can go, and the second is then the last.
    const first = await readHttp(test, "admin", `${game}/key/retire`, { key: projectKey });
    expect(first.status).toBe(200);
    const newest = keys.find(entry => entry.key !== projectKey)?.key ?? "";
    const again = await readHttp(test, "admin", `${game}/key/retire`, { key: newest });
    expect(again.status).toBe(400);
  });

  // Catches a schema with problems stored as it stands (the server would then read its packets by
  // a table of fields nobody checked) and an answer that hides what is wrong with it.
  it("registerSchema of a schema with problems is 400 schema with the problems, and stores nothing", async () => {
    const test = await bench();
    const answer = await readHttp(test, "admin", `${game}/schema`, { data: { version: "1.0" } });
    expect(answer.status).toBe(400);
    const body = answer.body as { error: string; problems: string[] };
    expect(body.error).toBe("schema");
    expect(body.problems).toHaveLength(1);
    expect(body.problems[0]).toContain("version");
    const stored = await rows<{ schema: string }>(
      test.shared,
      "SELECT schema FROM schemas WHERE project = ?",
      project
    );
    expect(stored.map(row => row.schema)).toEqual(["1-0-0"]);
  });
});

describe("the audit row", { timeout: 30_000 }, () => {
  // Catches a read that dies, or answers 5xx, because its audit row could not be written (a full
  // or broken shared database would lock the console out), and a failure nobody can see in the log.
  it("when the audit insert fails the read still answers and `analytics:audit-failed` is logged", async () => {
    const test = await fixtureBench();
    await test.shared.prepare("DROP TABLE audit").run();
    const answer = await readHttp(test, "admin", game);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ id: project, status: "active" });
    const metrics = await bodyOf(readHttp(test, "admin", `${game}/quality`, { range: threeDays }));
    expect(metrics).toHaveProperty("packets");
    test.app.log.expect().toHaveEvent("analytics:audit-failed", { method: "projects.get" });
    test.app.log.expect().toHaveEvent("analytics:audit-failed", { method: "quality.summary" });
    expect(await statusOf(readHttp(test, "admin", `${game}/records`, { range: threeDays }))).toBe(
      200
    );
  });

  // Catches a row written with the text "undefined" (not JSON, so the audit page would fail to
  // read it) when a call has no detail to record.
  it("a call with no detail leaves a row whose detail is an empty object", async () => {
    const test = await fixtureBench();
    const actor = { id: "rita@example.com", role: "read" as const };
    // an untyped caller that omits the detail
    const untyped = test.app.analytics.audit.record as (...parts: unknown[]) => Promise<unknown>;
    await untyped(test.env, actor, "metrics.query", project);
    const [row] = await rows<{ detail: string; method: string; project: string }>(
      test.shared,
      "SELECT method, project, detail FROM audit"
    );
    expect(row).toEqual({ method: "metrics.query", project, detail: "{}" });
  });
});

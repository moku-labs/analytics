// The bench of the read tests: the recorded fixture `../fixtures/read/read.json` in a real local
// D1, the metric tables filled by the real hourly run of 03:17 and the nightly run of 03:23 on
// 2026-12-05, and the read clock set to 10:00 that day.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, AuditActor } from "../../types";
import { at, type Bench, type BenchOptions, bench } from "./harness";

/** The player ids of the read fixture, P1 to P10 of `../fixtures/read/make.ts`. */
export const fixturePlayers = ["Ab", "Bb", "Cb", "Db", "Eb", "Fa", "Ga", "Ha", "Pw", "Pm"].map(
  name => name.padEnd(22, "x")
);

/** P1 of the fixture: a player on 2026-12-03, 12-04 (paid) and 12-05. */
export const P1 = "Ab".padEnd(22, "x");

/** P2 of the fixture: a player on 2026-12-03, 12-04 (paid) and 12-05. */
export const P2 = "Bb".padEnd(22, "x");

/** A viewer of the console. */
export const reader: Actor = { id: "rita@example.com", role: "read" };

/** A verified sign-in with no role, as the console might pass it on by mistake. */
const signedInOnly: AuditActor = { id: "guest@example.com", role: "none" };
export const nobody = signedInOnly as Actor;

/** A value hidden by the under-5 rule. */
// oxlint-disable-next-line unicorn/no-null -- `value: null` is the wire form of a hidden value
export const hidden = { value: null, suppressed: true };

/**
 * Inserts the read fixture into the game database: one `exec` call for all tables, one statement
 * per table that reads the table's rows (in file order) from one JSON literal. Every `prepare` and
 * `bind` on a miniflare binding is a call into the worker, so a statement per row costs a call
 * each. The rows of a table share their keys.
 */
export async function loadRead(game: D1Database): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "..", "fixtures", "read", "read.json");
  const fixture: Record<string, Record<string, string | number | null>[]> = JSON.parse(
    readFileSync(file, "utf8")
  );
  const lines: string[] = [];
  for (const [table, list] of Object.entries(fixture)) {
    const first = list[0];
    if (first === undefined) continue;
    const keys = Object.keys(first);
    const picks = keys.map(key => `json_extract(value, '$.${key}')`).join(", ");
    const literal = JSON.stringify(list).replaceAll("'", "''");
    lines.push(
      `INSERT INTO ${table} (${keys.join(", ")}) SELECT ${picks} FROM json_each('${literal}') ORDER BY key`
    );
  }
  await game.exec(lines.join(";\n"));
}

/**
 * A bench with the read fixture after the hourly run of 03:17 and, unless `night` is false, the
 * nightly run of 03:23 on 2026-12-05 (the night of 2026-12-04); the clock is then 10:00.
 */
export async function readBench(night = true, options: BenchOptions = {}): Promise<Bench> {
  const test = await bench(options);
  await loadRead(test.game);
  test.alive();
  at("2026-12-05T03:17:00Z");
  await test.app.analytics.rollup.hourly(test.env);
  if (night) {
    test.alive();
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
  }
  test.alive();
  at("2026-12-05T10:00:00Z");
  return test;
}

/** The audit rows of the shared database, oldest first, with the detail parsed. */
export async function auditRows(shared: D1Database) {
  const result = await shared
    .prepare("SELECT actor, role, method, project, detail FROM audit ORDER BY id")
    .all<{ actor: string; role: string; method: string; project: string; detail: string }>();
  return result.results.map(row => ({ ...row, detail: JSON.parse(row.detail) }));
}

/** The answer of one read route: its status and its body parsed, with the raw text kept. */
export type HttpAnswer = { status: number; body: unknown; text: string };

/**
 * One request through the app's router and the fake guard of `harness.ts`: `GET` without a body,
 * `POST` with the body as JSON.
 */
export async function readHttp(
  test: Bench,
  role: Actor["role"],
  route: string,
  body?: unknown
): Promise<HttpAnswer> {
  const headers = {
    "x-role": role,
    "x-actor": `${role}@example.com`,
    "content-type": "application/json"
  };
  const request = new Request(`https://analytics.test${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const response = await test.app.server.handle(request, test.env, test.exec);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, text };
}

/** The sorted keys of an object, for exact key-set checks. */
export function keysOf(value: object): string[] {
  return Object.keys(value).toSorted();
}

/**
 * The parsed body of an answer, for a test that reads one field of it.
 *
 * @param answer - The pending answer of `readHttp`.
 * @returns Its body.
 */
export async function bodyOf(answer: Promise<HttpAnswer>): Promise<unknown> {
  const { body } = await answer;
  return body;
}

/**
 * The status of an answer.
 *
 * @param answer - The pending answer of `readHttp`.
 * @returns Its status.
 */
export async function statusOf(answer: Promise<HttpAnswer>): Promise<number> {
  const { status } = await answer;
  return status;
}

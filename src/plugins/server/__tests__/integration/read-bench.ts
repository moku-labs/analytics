// The bench of the read tests: the recorded fixture `../fixtures/read/read.json` in a real local
// D1, the metric tables filled by the real hourly run of 03:17 and the nightly run of 03:23 on
// 2026-12-05, and the read clock set to 10:00 that day.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, AuditActor } from "../../types";
import { at, type Bench, bench } from "./harness";

/** A viewer of the console. */
export const reader: Actor = { id: "rita@example.com", role: "read" };

/** A verified sign-in with no role, as the console might pass it on by mistake. */
const signedInOnly: AuditActor = { id: "guest@example.com", role: "none" };
export const nobody = signedInOnly as Actor;

/** A value hidden by the under-5 rule. */
// oxlint-disable-next-line unicorn/no-null -- `value: null` is the wire form of a hidden value
export const hidden = { value: null, suppressed: true };

/** Inserts the read fixture into the game database. */
export async function loadRead(game: D1Database): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "..", "fixtures", "read", "read.json");
  const fixture: Record<string, Record<string, string | number | null>[]> = JSON.parse(
    readFileSync(file, "utf8")
  );
  const statements: D1PreparedStatement[] = [];
  for (const [table, list] of Object.entries(fixture)) {
    for (const row of list) {
      const keys = Object.keys(row);
      const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`;
      statements.push(game.prepare(sql).bind(...Object.values(row)));
    }
  }
  await game.batch(statements);
}

/**
 * A bench with the read fixture after the hourly run of 03:17 and, unless `night` is false, the
 * nightly run of 03:23 on 2026-12-05 (the night of 2026-12-04); the clock is then 10:00.
 */
export async function readBench(night = true): Promise<Bench> {
  const test = await bench();
  await loadRead(test.game);
  at("2026-12-05T03:17:00Z");
  await test.app.analytics.rollup.hourly(test.env);
  if (night) {
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
  }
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

/** The sorted keys of an object, for exact key-set checks. */
export function keysOf(value: object): string[] {
  return Object.keys(value).toSorted();
}

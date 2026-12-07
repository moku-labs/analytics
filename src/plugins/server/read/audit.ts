/**
 * @file `audit.list` (build stage 6): the audit log of the shared database, newest first, a page of
 * `listPageRows` rows, the cursor the id of the last row. The table has no index but its row id,
 * which grows with time, so a page walks the ids down from the cursor and stops at the page's last
 * row: it reads the rows newer than the range it has to step over, plus the page.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { Actor, AuditApi, AuditPage, AuditQuery, AuditRow, ServerContext } from "../types";
import { guardedCall, listPageRows, ok, type ReadModules } from "./guard";
import { isAuditQuery } from "./input";

const dayMs = 86_400_000;

/** An `audit` row as stored. */
type StoredAudit = Omit<AuditRow, "detail"> & { id: number; detail: string };

/** One filter of `audit.list`: the column, the comparison and the value, unset when not asked. */
type AuditFilter = { column: string; operator: "=" | "<"; value: string | number | undefined };

/**
 * One page of the log.
 *
 * @param database - The shared database.
 * @param input - The query.
 * @returns The page.
 * @example
 * await listAudit(database, { range: { from: "2026-12-01", to: "2026-12-05" } }); // { rows: [ … ], more: true, cursor: "9120" }
 */
export async function listAudit(database: D1Database, input: AuditQuery): Promise<AuditPage> {
  // The range as the time bounds the first two parameters hold: its first day through its last.
  const values: (string | number)[] = [
    Date.parse(`${input.range.from}T00:00:00Z`),
    Date.parse(`${input.range.to}T00:00:00Z`) + dayMs
  ];

  // The filters given, each bound as the next parameter; the cursor walks the ids down.
  const filters: readonly AuditFilter[] = [
    { column: "actor", operator: "=", value: input.actor },
    { column: "project", operator: "=", value: input.project },
    {
      column: "id",
      operator: "<",
      value: input.cursor === undefined ? undefined : Number(input.cursor)
    }
  ];
  let kept = "";
  for (const { column, operator, value } of filters) {
    if (value === undefined) continue;
    values.push(value);
    kept += ` AND ${column} ${operator} ?${values.length}`;
  }

  // Read the page, with one row more to know whether another page follows.
  const found = await database
    .prepare(
      `SELECT id, at, actor, role, method, project, detail FROM audit WHERE at >= ?1 AND at < ?2${kept}
       ORDER BY id DESC LIMIT ${listPageRows + 1}`
    )
    .bind(...values)
    .all<StoredAudit>();
  const page = found.results.slice(0, listPageRows);
  const last = page.at(-1);
  const more = found.results.length > listPageRows;

  // Assemble the rows without their ids, and the cursor of the next page.
  return {
    rows: page.map(({ id: _id, detail, ...row }) => ({ ...row, detail: JSON.parse(detail) })),
    more,
    ...(more && last ? { cursor: String(last.id) } : {})
  };
}

/**
 * Builds `audit.list`: admin only, one audit row a call like every read method.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @returns The method.
 */
export function auditList(ctx: ServerContext, modules: ReadModules): AuditApi["list"] {
  return guardedCall(
    ctx,
    modules,
    "audit.list",
    isAuditQuery,
    async (env: WorkerEnv, _actor: Actor, input: AuditQuery) =>
      ok(await listAudit(modules.projects.shared().prepare(env), input))
  );
}

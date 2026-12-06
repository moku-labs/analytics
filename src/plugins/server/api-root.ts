/**
 * @file Composes the module factories into the `Api` of the server plugin: ingest, forget, time,
 * the scheduled runs with the issues, the source-map upload, receipts, the read API and the audit
 * log.
 */
import { createAuditApi } from "./audit/api";
import { createForgetApi } from "./forget/api";
import { createIngestApi } from "./ingest/api";
import { createIssuesApi } from "./issues/api";
import { createPlayersApi } from "./players/api";
import { createProjectsApi } from "./projects/api";
import { createReadApi } from "./read/api";
import { auditList } from "./read/audit";
import { createReceiptsApi } from "./receipts/api";
import { createRetentionApi } from "./retention/api";
import { createRollupApi } from "./rollup/api";
import { createSourcemapsApi } from "./sourcemaps/api";
import { createTimeApi } from "./time/api";
import type { Api, RunsModule, ServerContext } from "./types";

/**
 * Builds the API of the server plugin: ingest, time, the scheduled runs, source maps, receipts,
 * the read API and the audit log.
 *
 * @param ctx - The plugin context.
 * @returns The full `Api` shape.
 */
export function createApi(ctx: ServerContext): Api {
  const projects = createProjectsApi(ctx);
  const time = createTimeApi(ctx, projects);
  const audit = createAuditApi(ctx, projects);

  // The scheduled runs first: `projects.run` of the read API starts their one-game runs.
  const sourcemaps = createSourcemapsApi(ctx, projects);
  const retention = createRetentionApi(ctx, projects);
  const issues = createIssuesApi(projects, sourcemaps);
  const rollup = createRollupApi(ctx, { projects, retention, issues });
  const forget = createForgetApi(ctx, projects);
  const runs: RunsModule = {
    hourlyOne: rollup.hourlyOne,
    nightOne: rollup.nightOne,
    retention: retention.run,
    forget: forget.one
  };
  const modules = { projects, audit, players: createPlayersApi(), runs };
  const read = createReadApi(ctx, modules);
  return {
    ingest: createIngestApi(ctx, { projects, time }),
    forget: { accept: forget.accept, run: forget.run },
    time: { answer: time.answer },
    rollup: { hourly: rollup.hourly, daily: rollup.daily },
    sourcemaps: { put: sourcemaps.put },
    receipts: createReceiptsApi(ctx, projects),
    read,
    audit: { ...audit, list: auditList(ctx, modules) }
  };
}

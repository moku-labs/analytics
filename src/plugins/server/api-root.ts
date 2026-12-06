/**
 * @file Composes the module factories into the `Api` of the server plugin. Built: ingest, time,
 * the scheduled runs with the issues, the source-map upload, the read API and the audit log;
 * `receipts.check` (stage 7) throws "not implemented".
 */
import { createAuditApi } from "./audit/api";
import { createIngestApi } from "./ingest/api";
import { createIssuesApi } from "./issues/api";
import { createProjectsApi } from "./projects/api";
import { createReadApi } from "./read/api";
import { auditList } from "./read/audit";
import { createRetentionApi } from "./retention/api";
import { createRollupApi } from "./rollup/api";
import { createSourcemapsApi } from "./sourcemaps/api";
import { createTimeApi } from "./time/api";
import type { Api, ServerContext } from "./types";

/**
 * Stands in for a method whose module is not built yet.
 *
 * @throws {Error} Always.
 */
function notBuilt(): never {
  throw new Error("not implemented");
}

/**
 * Builds the API of the server plugin: ingest, time, the scheduled runs, source maps, receipts,
 * the read API and the audit log. Each build stage replaces its methods with its module factory.
 *
 * @param ctx - The plugin context.
 * @returns The full `Api` shape; a method not built yet throws.
 */
export function createApi(ctx: ServerContext): Api {
  const projects = createProjectsApi(ctx);
  const time = createTimeApi(ctx, projects);
  const audit = createAuditApi(ctx, projects);
  const modules = { projects, audit };
  const read = createReadApi(ctx, modules);
  const sourcemaps = createSourcemapsApi(ctx, projects);
  const retention = createRetentionApi(ctx, projects);
  const issues = createIssuesApi(projects, sourcemaps);
  return {
    ingest: createIngestApi(ctx, { projects, time }),
    time: { answer: time.answer },
    rollup: createRollupApi(ctx, { projects, retention, issues }),
    sourcemaps: { put: sourcemaps.put },
    receipts: { check: notBuilt },
    read,
    audit: { ...audit, list: auditList(ctx, modules) }
  };
}

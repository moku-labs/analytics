/**
 * @file Composes the module factories into the `Api` of the server plugin. Built: ingest, time,
 * the scheduled runs with the issues, the source-map upload, `audit.record` and the read methods
 * of build stage 4 (`metrics.query`, `sessions.health`, `quality.summary`); every other method
 * throws "not implemented" until its stage.
 */
import { createAuditApi } from "./audit/api";
import { createIngestApi } from "./ingest/api";
import { createIssuesApi } from "./issues/api";
import { createProjectsApi } from "./projects/api";
import { createReadApi } from "./read/api";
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
  const read = createReadApi(ctx, { projects, audit });
  const sourcemaps = createSourcemapsApi(ctx, projects);
  const retention = createRetentionApi(ctx, projects);
  const issues = createIssuesApi(projects, sourcemaps);
  return {
    ingest: createIngestApi(ctx, { projects, time }),
    time: { answer: time.answer },
    rollup: createRollupApi(ctx, { projects, retention, issues }),
    sourcemaps: { put: sourcemaps.put },
    receipts: { check: notBuilt },
    read: {
      projects: {
        list: notBuilt,
        get: notBuilt,
        setControl: notBuilt,
        setBudget: notBuilt,
        setRetention: notBuilt,
        rotateKey: notBuilt,
        retireKey: notBuilt,
        registerSchema: notBuilt
      },
      metrics: read.metrics,
      sessions: read.sessions,
      quality: { summary: read.quality.summary, quarantine: notBuilt },
      issues: { list: notBuilt, get: notBuilt, setStatus: notBuilt },
      records: { search: notBuilt, session: notBuilt },
      players: { unique: notBuilt, get: notBuilt, export: notBuilt, delete: notBuilt }
    },
    audit
  };
}

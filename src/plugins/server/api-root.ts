/**
 * @file Composes the module factories into the `Api` of the server plugin. Stage 2 switches on
 * ingest, time and the daily run; every other method throws "not implemented" until its stage.
 */
import { createIngestApi } from "./ingest/api";
import { createProjectsApi } from "./projects/api";
import { createRetentionApi } from "./retention/api";
import { createRollupApi } from "./rollup/api";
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
  return {
    ingest: createIngestApi(ctx, { projects, time }),
    time: { answer: time.answer },
    rollup: createRollupApi(ctx, projects, createRetentionApi(ctx, projects)),
    sourcemaps: { put: notBuilt },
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
      metrics: { query: notBuilt },
      sessions: { health: notBuilt },
      quality: { summary: notBuilt, quarantine: notBuilt },
      issues: { list: notBuilt, get: notBuilt, setStatus: notBuilt },
      records: { search: notBuilt, session: notBuilt },
      players: { unique: notBuilt, get: notBuilt, export: notBuilt, delete: notBuilt }
    },
    audit: { record: notBuilt, list: notBuilt }
  };
}

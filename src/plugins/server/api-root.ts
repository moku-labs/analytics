/**
 * @file Composes the module factories into the `Api` of the server plugin. In the skeleton no
 * module is switched on: every method throws "not implemented" until its build stage.
 */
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
 * @param _ctx - The plugin context.
 * @returns The full `Api` shape; every method throws until its stage.
 */
export function createApi(_ctx: ServerContext): Api {
  return {
    ingest: { accept: notBuilt },
    time: { answer: notBuilt },
    rollup: { hourly: notBuilt, daily: notBuilt },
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

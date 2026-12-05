/**
 * @file The ingest module (build stage 2): `accept`, the order of work of spec 02 "ingest", each
 * step naming its refusal and its cost. Never throws: any failure answers `200` `counted`.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { checkPacket, isPacket } from "../../../protocol";
import { controlOf } from "../budget/api";
import { dayOf } from "../calendar";
import type { ProjectsModule } from "../projects/api";
import { notConfigured } from "../time/api";
import type { IngestApi, ProjectControl, ServerContext } from "../types";
import { answerJson, projectOf } from "./answer";
import { passLayers } from "./gate";
import { type IngestModules, quarantine, store } from "./outcomes";
import { addPending } from "./pending";

/**
 * The `quietHours` of a `counted` answer, when the database refused (N10): try again within the
 * hour; the daily limits reset at 00:00 UTC.
 *
 * @example
 * controlOf(project.control, "full", now).quietHours = countedQuietHours;
 */
export const countedQuietHours = 1;

const openControl: ProjectControl = Object.freeze({ collect: true, sample: 1, off: [] });

/**
 * The text of a body as JSON, or `undefined` when it is not JSON.
 *
 * @param bytes - The body.
 * @returns The parsed value.
 */
function parsed(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/**
 * The whole order of work: the layers, the format check, then quarantine or store.
 *
 * @param ctx - The plugin context.
 * @param modules - The ingest modules.
 * @param env - The request's bindings.
 * @param request - The request.
 * @param project - The project id of the path.
 * @returns The answer.
 */
async function acceptPacket(
  ctx: ServerContext,
  modules: IngestModules,
  env: WorkerEnv,
  request: Request,
  project: string
): Promise<Response> {
  const passed = await passLayers(ctx, modules.projects, env, request, project);
  if ("refused" in passed) return passed.refused;
  const value = parsed(passed.bytes);
  const envelope = isPacket(value) ? value : undefined;
  const schema = envelope ? passed.found.schemas.get(envelope.schema) : undefined;
  const result = checkPacket(value, schema, passed.found.row.switches);
  if (result.verdict === "refuse") return answerJson(400, { error: "not-a-packet" });
  if (result.verdict === "quarantine") {
    return quarantine(modules, ctx, env, passed, result, envelope);
  }
  return store(modules, ctx, env, passed, result);
}

/**
 * The answer to a failure: `200` `counted` with `quietHours: 1`, one warning without the body,
 * and a pending `packets.counted` for a configured project.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param project - The project id of the path.
 * @param error - What was thrown.
 * @returns The answer.
 */
function counted(
  ctx: ServerContext,
  projects: ProjectsModule,
  project: string,
  error: unknown
): Response {
  const now = Date.now();
  const day = dayOf(now);
  const known = projects.configured(project);
  const reason = error instanceof Error ? error.message : "unknown";
  ctx.log.warn("analytics:ingest-counted", { project: known ? project : "", reason });
  if (known) addPending(ctx.state, project, day, "packets.counted");
  const own = projects.cached(project)?.row.control ?? openControl;
  const control = { ...controlOf(own, "full", now), quietHours: countedQuietHours };
  return answerJson(200, { status: "counted", day, control });
}

/**
 * Builds the ingest module: size, project, signature, rate limit, budget, format, then one
 * `batch()` on the game database. Any failure answers `200` `counted`.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and time modules.
 * @returns The ingest API.
 */
export function createIngestApi(ctx: ServerContext, modules: IngestModules): IngestApi {
  return {
    accept: async (env, _exec, request) => {
      if (ctx.config.shared === "") return notConfigured(ctx);
      const project = projectOf(new URL(request.url), "ingest");
      try {
        return await acceptPacket(ctx, modules, env, request, project);
      } catch (error) {
        return counted(ctx, modules.projects, project, error);
      }
    }
  };
}

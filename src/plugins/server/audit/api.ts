/**
 * @file The audit module (`record`, build stage 4; `list` is `read/audit.ts`): one row of the shared database
 * per call. `record` never throws: a failed write is logged and the read still answers (else a full
 * database would lock the console out). A call that names a player records a hash of the id, never
 * the id (`playerHash` of the root `hash.ts`).
 */
import type { AuditApi, ProjectsModule, ServerContext } from "../types";

/**
 * Builds the audit module over the shared database.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module, for the shared database.
 * @returns The module without `list`, which `read/audit.ts` builds over the guard.
 */
export function createAuditApi(
  ctx: ServerContext,
  projects: ProjectsModule
): Omit<AuditApi, "list"> {
  return {
    record: async (env, actor, method, project, detail) => {
      try {
        await projects
          .shared()
          .run(
            env,
            "INSERT INTO audit (at, actor, role, method, project, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            Date.now(),
            actor.id,
            actor.role,
            method,
            project,
            JSON.stringify(detail ?? {})
          );
      } catch {
        ctx.log.warn("analytics:audit-failed", { method });
      }
    }
  };
}

/**
 * @file The audit module (`record`: build stage 4, `list`: stage 6): one row of the shared database
 * per call. `record` never throws: a failed write is logged and the read still answers (else a full
 * database would lock the console out). A call that names a player records a hash of the id, never
 * the id.
 */
import type { ProjectsModule } from "../projects/api";
import type { AuditApi, ServerContext } from "../types";

/**
 * The first 16 hex characters of `sha256` of a player id: what an audit row holds instead of it.
 *
 * @param _player - The exact player id.
 * @throws {Error} Always, until build stage 6 (the player methods).
 * @example
 * await playerHash("Qm3x0c1bq7yJfT2aV9dKzA"); // 16 hex characters
 */
export function playerHash(_player: string): Promise<string> {
  throw new Error("not implemented");
}

/**
 * Builds the audit module over the shared database.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module, for the shared database.
 * @returns The module; `list` throws until build stage 6.
 */
export function createAuditApi(ctx: ServerContext, projects: ProjectsModule): AuditApi {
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
    },
    list: () => {
      throw new Error("not implemented");
    }
  };
}

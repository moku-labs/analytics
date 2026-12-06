/**
 * @file The audit module (`record`, build stage 4; `list` is `read/audit.ts`): one row of the shared database
 * per call. `record` never throws: a failed write is logged and the read still answers (else a full
 * database would lock the console out). A call that names a player records a hash of the id, never
 * the id.
 */
import { sha256 } from "../../../protocol";
import type { ProjectsModule } from "../projects/api";
import type { AuditApi, ServerContext } from "../types";

/** Hex characters of the hash an audit row keeps of a player id (spec 04 "Read API"). */
const hashChars = 16;

/**
 * The first 16 hex characters of `sha256` of a player id: what an audit row holds instead of it.
 * The same id gives the same hash, so support can match a request to its audit rows.
 *
 * @param player - The exact player id.
 * @returns 16 hex characters.
 * @example
 * playerHash("Qm3x0c1bq7yJfT2aV9dKzA"); // 16 hex characters, the same for the same id
 */
export function playerHash(player: string): string {
  const digest = sha256(new TextEncoder().encode(player));
  const hex = [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, hashChars);
}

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

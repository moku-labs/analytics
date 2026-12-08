/**
 * @file Ingest steps 1 to 5, cheapest first (spec 02 "ingest"): the body under its cap, the
 * project, the signature, the rate limit and today's budget step. Each refusal writes nothing; the
 * budget read of step 5 comes before any write, so a closed day is known in a new isolate too.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { limits } from "../../../protocol";
import { controlOf, stepOf } from "../budget";
import { dayFraction, dayOf } from "../calendar";
import { answerJson, overRateLimit, rateLimitSeconds, readCapped, signedByProject } from "../http";
import { usedOf } from "../sql";
import { receivedAt } from "../state";
import type {
  BudgetStep,
  CachedProject,
  ProjectRow,
  ProjectsModule,
  ServerContext,
  State
} from "../types";

/**
 * A request that passed every layer: its body, its project and today's step.
 */
export type Passed = {
  /** The cached project row and its schemas. */
  found: CachedProject;
  /** The body bytes. */
  bytes: Uint8Array;
  /** Server time, ms. */
  now: number;
  /** Server UTC day. */
  day: string;
  /** Today's step, never `closed`. */
  step: BudgetStep;
  /**
   * The country Cloudflare gives for the request's IP address (with a VPN, the VPN's country):
   * two capital letters, or `""` when unknown (`XX`, Tor `T1`, malformed, no `cf`). Never the
   * phone's `from.region`.
   */
  country: string;
};

/** Today's budget picture of a project. */
type Today = { day: string; used: number; step: BudgetStep };

// Cloudflare's code for an unknown country.
const unknownCountry = "XX";

/**
 * Whether a value is a known country code: two capital letters, not Cloudflare's unknown.
 *
 * @param value - The value to test.
 * @returns `true` for a known country code.
 * @example
 * isCountryCode("ES"); // true
 */
function isCountryCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value) && value !== unknownCountry;
}

/**
 * The country of the request's IP address, from `request.cf.country`. Only two capital letters
 * count: Tor's `T1` fails that already, Cloudflare's `XX` (unknown) is refused by name, and
 * anything else is unknown too.
 *
 * @param request - The request.
 * @returns Two capital letters, or `""`.
 * @example
 * countryOf(new Request("https://example.test")); // ""
 */
export function countryOf(request: Request): string {
  const country = (request as { cf?: { country?: unknown } }).cf?.country;
  return isCountryCode(country) ? country : "";
}

/**
 * A refusal with an error code.
 *
 * @param status - The HTTP status.
 * @param error - The code.
 * @returns The refusal.
 */
function refused(status: number, error: string): { refused: Response } {
  return { refused: answerJson(status, { error }) };
}

/**
 * Stores today's count of a project and the step it gives.
 *
 * @param state - The plugin state.
 * @param row - The project row.
 * @param used - Packets of the day.
 * @param now - Server time, ms.
 * @returns The picture.
 */
export function rememberToday(state: State, row: ProjectRow, used: number, now: number): Today {
  const today = { day: dayOf(now), used, step: stepOf(used, row.budget, dayFraction(now)) };
  state.budget.set(row.project, today);
  return today;
}

/**
 * Today's step: the isolate's picture, or one read of the game database (2 rows read, nothing
 * written) when this isolate has none for today.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param row - The project row.
 * @param now - Server time, ms.
 * @returns The picture.
 */
async function todayOf(
  ctx: ServerContext,
  projects: ProjectsModule,
  env: WorkerEnv,
  row: ProjectRow,
  now: number
): Promise<Today> {
  // The isolate already knows today.
  const known = ctx.state.budget.get(row.project);
  if (known?.day === dayOf(now)) return known;

  // One read of the game database, then remember the day.
  const count = await projects
    .db(row.project)
    .first<{ first: number | null; last: number | null }>(
      env,
      "SELECT (SELECT first_id FROM days WHERE day = ?) AS first, (SELECT MAX(id) FROM packets) AS last",
      dayOf(now)
    );
  return rememberToday(ctx.state, row, usedOf(count ?? undefined), now);
}

/**
 * The `429` of a closed day or of the rate limit, with the `control` the game obeys.
 *
 * @param row - The project row.
 * @param step - The step in force.
 * @param now - Server time, ms.
 * @param headers - `retry-after` for the rate limit.
 * @returns The refusal.
 */
function tooMany(
  row: ProjectRow,
  step: BudgetStep,
  now: number,
  headers: Record<string, string> = {}
): { refused: Response } {
  return { refused: answerJson(429, { control: controlOf(row.control, step, now) }, headers) };
}

/**
 * Runs the layers of steps 1 to 5 in order.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param request - The request.
 * @param project - The project id of the path.
 * @returns The refusal, or what passed.
 */
export async function passLayers(
  ctx: ServerContext,
  projects: ProjectsModule,
  env: WorkerEnv,
  request: Request,
  project: string
): Promise<Passed | { refused: Response }> {
  // Cheap refusals first: body size, project, signature.
  const bytes = await readCapped(request, limits.packetBytes);
  if (!bytes) return refused(413, "too-large");
  const found = await projects.lookup(env, project);
  if (!found || found.row.status === "paused") return refused(404, "unknown-project");
  const sig = new URL(request.url).searchParams.get("sig") ?? "";
  if (!(await signedByProject(bytes, sig, found.row.keys))) return refused(401, "bad-signature");

  // Rate limit: refuse with the step the isolate last saw.
  const now = receivedAt(ctx.state);
  if (await overRateLimit(env, ctx.config.rateLimit, project, request)) {
    const step = ctx.state.budget.get(project)?.step ?? "full";
    return tooMany(found.row, step, now, { "retry-after": String(rateLimitSeconds) });
  }

  // Today's budget step: a closed day refuses, else the request passes.
  const today = await todayOf(ctx, projects, env, found.row, now);
  if (today.step === "closed") return tooMany(found.row, "closed", now);
  return { found, bytes, now, day: today.day, step: today.step, country: countryOf(request) };
}

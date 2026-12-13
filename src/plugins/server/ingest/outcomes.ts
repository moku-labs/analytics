/**
 * @file Ingest steps 6 to 8 (spec 02 "ingest", spec 04): a quarantined packet keeps one capped
 * row, an accepted one is one `batch()`, and every answer carries the day, the `control` of the
 * step and the time signed with the packet id as nonce.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { CheckResult, Packet } from "../../../protocol";
import { controlOf } from "../budget";
import { isoWeek } from "../calendar";
import { answerJson } from "../http";
import { calendarOf } from "../player-calendar";
import { rowsOf, usedOf } from "../sql";
import type {
  BudgetStep,
  PlayerFacts,
  ProjectsModule,
  ServerContext,
  State,
  TimeModule
} from "../types";
import { type Passed, rememberToday } from "./gate";
import { addPending, pendingOf, settlePending } from "./pending";
import { packetStatements, quarantineStatement } from "./statements";

/**
 * The modules ingest works with.
 */
export type IngestModules = {
  /** The project rows and the databases. */
  projects: ProjectsModule;
  /** The signed time. */
  time: TimeModule;
};

/** The `ok` verdict of `checkPacket`. */
type Clean = Extract<CheckResult, { verdict: "ok" }>;

/** The `quarantine` verdict of `checkPacket`. */
type Quarantined = Extract<CheckResult, { verdict: "quarantine" }>;

/**
 * The `200` answer: what happened, the day, the `control` of the step and, with a time key, the
 * time signed with the packet id as nonce.
 *
 * @param modules - The ingest modules.
 * @param passed - The request that passed the layers.
 * @param status - What happened to the packet.
 * @param step - The step in force after it.
 * @param nonce - The packet id.
 * @returns The answer.
 */
async function answered(
  modules: IngestModules,
  passed: Passed,
  status: "accepted" | "duplicate" | "quarantined",
  step: BudgetStep,
  nonce: string
): Promise<Response> {
  const { found, now, day } = passed;
  const control = controlOf(found.row.control, step, now);
  const time = await modules.time.signed(found.row.project, nonce);
  return answerJson(200, time ? { status, day, control, time } : { status, day, control });
}

/**
 * Counts a quarantine row of today against the cap of this isolate.
 *
 * @param state - The plugin state.
 * @param project - The project id.
 * @param day - Server UTC day.
 * @param cap - `limits.quarantineRows`.
 * @returns Whether a row may still be written.
 */
function takeQuarantineRow(state: State, project: string, day: string, cap: number): boolean {
  const known = state.quarantine.get(project);
  const today = known?.day === day ? known : { day, rows: 0 };
  if (today.rows >= cap) return false;
  state.quarantine.set(project, { day, rows: today.rows + 1 });
  return true;
}

/**
 * Step 6 `quarantine`: one row with the body cut to 4 000 characters while this isolate's count
 * of the day is under `limits.quarantineRows`, else only a pending counter moves.
 *
 * @param modules - The ingest modules.
 * @param ctx - The plugin context.
 * @param env - The request's bindings.
 * @param passed - The request that passed the layers.
 * @param result - The quarantine verdict.
 * @param envelope - The packet's envelope, which `checkPacket` checked before quarantining.
 * @returns The answer `quarantined`.
 */
export async function quarantine(
  modules: IngestModules,
  ctx: ServerContext,
  env: WorkerEnv,
  passed: Passed,
  result: Quarantined,
  envelope: Packet | undefined
): Promise<Response> {
  // Gather the project and the stored envelope fields.
  const { found, now, day, bytes, step } = passed;
  const project = found.row.project;

  // Under the isolate's cap: write one capped row; over it: only count it as pending.
  if (takeQuarantineRow(ctx.state, project, day, found.row.limits.quarantineRows)) {
    const database = modules.projects.db(project);
    const row = quarantineStatement(database.prepare(env), {
      day,
      receivedAt: now,
      reason: result.reason,
      detail: result.detail,
      schema: envelope?.schema ?? "",
      version: envelope?.from.version ?? "",
      build: envelope?.from.build ?? 0,
      platform: envelope?.from.platform ?? "",
      text: new TextDecoder().decode(bytes),
      size: bytes.length
    });
    await database.batch(env, [row]);
  } else {
    addPending(ctx.state, project, day, "packets.quarantined");
  }

  // Answer quarantined.
  return answered(modules, passed, "quarantined", step, envelope?.packet ?? "");
}

/**
 * The player facts of a clean packet, with the played days of its records (`calendarOf`) beside
 * the handler's day.
 *
 * @param clean - The `ok` verdict.
 * @param passed - The request that passed the layers.
 * @returns The facts.
 */
function factsOf(clean: Clean, passed: Passed): PlayerFacts {
  const { packet, player, from, session } = clean.packet;
  return {
    packet,
    player: player.id,
    receivedAt: passed.now,
    day: passed.day,
    week: isoWeek(passed.day),
    month: passed.day.slice(0, 7),
    version: from.version,
    platform: from.platform,
    country: passed.country,
    sample: session.sample,
    crashed: clean.flags.crashed,
    paid: clean.flags.paid,
    calendar: calendarOf(clean.packet, passed.now, passed.day)
  };
}

/**
 * Step 7 and 8 `ok`: one `batch()`; `accepted` or `duplicate` from its first statement, today's
 * count from its last, the pending counters settled when they rode on a new row.
 *
 * @param modules - The ingest modules.
 * @param ctx - The plugin context.
 * @param env - The request's bindings.
 * @param passed - The request that passed the layers.
 * @param clean - The `ok` verdict.
 * @returns The answer `accepted` or `duplicate`.
 */
export async function store(
  modules: IngestModules,
  ctx: ServerContext,
  env: WorkerEnv,
  passed: Passed,
  clean: Clean
): Promise<Response> {
  const { found, day, now } = passed;
  const project = found.row.project;

  // Build the packet's statements, with the pending counters that ride on them.
  const pending = pendingOf(ctx.state, project);
  const database = modules.projects.db(project);
  const statements = packetStatements(database.prepare(env), {
    clean,
    facts: factsOf(clean, passed),
    pending
  });

  // Write the batch; its first statement tells a new packet from a repeat.
  const results = await database.batch(env, statements);
  const isNew = (results[0]?.meta.changes ?? 0) > 0;

  // Settle the counters that rode on a new row, or count the repeat.
  if (isNew && pending) settlePending(ctx.state, project, pending);
  if (!isNew) addPending(ctx.state, project, day, "packets.duplicate");

  // Remember today's count, from the batch's last statement, and answer.
  const count = rowsOf<{ first: number | null; last: number | null }>(results.at(-1));
  const today = rememberToday(ctx.state, found.row, usedOf(count[0]), now);
  const status = isNew ? "accepted" : "duplicate";
  return answered(modules, passed, status, today.step, clean.packet.packet);
}

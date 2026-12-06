/**
 * @file game plugin — the scope every module reads and the kit of modules built over it. All state
 * lives in `ctx.state`, so a kit holds no data of its own: the API, the hooks, `onStart` and `onStop`
 * each build one over their context and all of them act on the same state.
 */
import { type ClockApi, createClockApi } from "./clock/api";
import { createErrorsApi, type ErrorsApi } from "./errors/api";
import { createForgetApi, type ForgetApi } from "./forget/api";
import { createGuardApi, type GuardApi } from "./guard/api";
import { createIdentityApi, type IdentityApi } from "./identity/api";
import { createPerfApi, type PerfApi } from "./perf/api";
import { createReceiptsApi } from "./receipts/api";
import { createRecordsApi, type RecordsApi } from "./records/api";
import { settings } from "./seams";
import { createSessionsApi, type SessionsApi } from "./sessions/api";
import { createSupportApi } from "./support/api";
import { createTransportApi, type TransportApi } from "./transport/api";
import type { GameContext, GameTeardownContext, ReceiptsApi, Scope, SupportApi } from "./types";

/**
 * The modules of the plugin, built in the order they depend on each other.
 */
export type Kit = {
  /** Catches, counts and fuses every failure. */
  guard: GuardApi;
  /** The one door into the buffer. */
  records: RecordsApi;
  /** The random player id. */
  identity: IdentityApi;
  /** Frame counts and their summary. */
  perf: PerfApi;
  /** Packets, the queue and the network. */
  transport: TransportApi;
  /** The session, its trail and its end. */
  sessions: SessionsApi;
  /** The game's errors. */
  errors: ErrorsApi;
  /** The support link. */
  support: SupportApi;
  /** The verified server time. */
  clock: ClockApi;
  /** Purchase receipts, checked by the server. */
  receipts: ReceiptsApi;
  /** The request to delete the player's data. */
  forget: ForgetApi;
};

/**
 * The scope of a context: the config, the state, the seams and transport filled in by `settings`,
 * and, outside `onStop`, the log and the context itself.
 *
 * @param ctx - The plugin context or the teardown context.
 * @returns The scope.
 */
export function createScope(ctx: GameContext | GameTeardownContext): Scope {
  const { transport, seams } = settings(ctx.config);
  const host = "log" in ctx ? ctx : undefined;
  return { config: ctx.config, state: ctx.state, seams, transport, log: host?.log, host };
}

/**
 * Builds every module over one scope.
 *
 * @param scope - The scope.
 * @returns The kit.
 */
export function createKit(scope: Scope): Kit {
  const guard = createGuardApi(scope);
  const records = createRecordsApi(scope);
  const identity = createIdentityApi(scope, guard);
  const perf = createPerfApi(scope, records);
  const clock = createClockApi(scope, guard);
  const transport = createTransportApi(scope, guard, clock);
  const sessions = createSessionsApi(scope, { records, identity, perf, transport });
  const errors = createErrorsApi(scope, { guard, records, sessions, transport });
  const support = createSupportApi(scope, records);
  const receipts = createReceiptsApi(scope, guard);
  const forget = createForgetApi(scope, { records, sessions, transport });
  return {
    guard,
    records,
    identity,
    perf,
    transport,
    sessions,
    errors,
    support,
    clock,
    receipts,
    forget
  };
}

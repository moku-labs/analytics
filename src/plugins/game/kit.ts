/**
 * @file game plugin — the scope every module reads and the kit of modules built over it. All state
 * lives in `ctx.state`, so a kit holds no data of its own: the API, the hooks, `onStart` and `onStop`
 * each build one over their context and all of them act on the same state.
 */
import { createClockApi } from "./clock/api";
import { createContextApi } from "./context/api";
import { createErrorsApi } from "./errors/api";
import { createGpuApi } from "./errors/gpu";
import { createForgetApi } from "./forget/api";
import { createGuardApi } from "./guard/api";
import { createIdentityApi } from "./identity/api";
import type {
  ClockApi,
  ContextApi,
  ErrorsApi,
  ForgetApi,
  GpuApi,
  GuardApi,
  IdentityApi,
  PerfApi,
  RecordsApi,
  SessionsApi,
  TransportApi
} from "./modules";
import { createPerfApi } from "./perf/api";
import { createReceiptsApi } from "./receipts/api";
import { createRecordsApi } from "./records/api";
import { settings } from "./seams";
import { createSessionsApi } from "./sessions/api";
import { createSupportApi } from "./support/api";
import { createTransportApi } from "./transport/api";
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
  /** The session, its note and its end. */
  sessions: SessionsApi;
  /** The state the first occurrence of an error carries. */
  context: ContextApi;
  /** The game's errors. */
  errors: ErrorsApi;
  /** A lost GPU, recorded by its outcome. */
  gpu: GpuApi;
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
 * The scope of a context: the config, the state, the seams, the transport and the context bounds filled in by `settings`,
 * and, outside `onStop`, the log and the context itself.
 *
 * @param ctx - The plugin context or the teardown context.
 * @returns The scope.
 */
export function createScope(ctx: GameContext | GameTeardownContext): Scope {
  const { transport, seams, context } = settings(ctx.config);
  const host = "log" in ctx ? ctx : undefined;
  return { config: ctx.config, state: ctx.state, seams, transport, context, log: host?.log, host };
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
  const transport = createTransportApi(scope, guard, clock, records);
  // A session that opens writes the late record of a lost GPU; `gpu` is built below, before any
  // session opens.
  const sessions = createSessionsApi(
    scope,
    { guard, records, identity, perf, transport, clock },
    () => gpu.settle(),
    () => gpu.discard()
  );
  const context = createContextApi(scope, records);
  const errors = createErrorsApi(scope, { guard, records, sessions, transport, context });
  const gpu = createGpuApi(scope, errors);
  const support = createSupportApi(scope, records);
  const receipts = createReceiptsApi(scope, guard);
  const forget = createForgetApi(scope, { records, sessions, transport, identity, gpu });
  return {
    guard,
    records,
    identity,
    perf,
    transport,
    sessions,
    context,
    errors,
    gpu,
    support,
    clock,
    receipts,
    forget
  };
}

/**
 * @file game plugin — `sessions`: closes a session the trail left open, starts a session with a
 * random id, the player id and the sampling of `control`, and follows background and resume.
 */
import { keptAt } from "../../../protocol";
import { blown } from "../guard/api";
import type { IdentityApi } from "../identity/api";
import type { PerfApi } from "../perf/api";
import type { RecordsApi } from "../records/api";
import type { TransportApi } from "../transport/api";
import type { GameHooks, Scope, SessionState } from "../types";
import { type EndStatus, endStatusOf } from "./status";
import { clearTrail, readTrail, type Trail, writeTrail } from "./trail";

/**
 * The sessions module.
 */
export type SessionsApi = {
  /**
   * Starts a session: a trail left open first gets its `session.end`; then a random id, the
   * player id from `identity`, `sample` from `control.sample` and `kept` from `keptAt`. A session
   * left out records and sends nothing but still writes its trail. No session while consent is
   * off, the fuse is blown or `control.collect` is false.
   */
  begin(): void;
  /** Ends the open session with `session.end` of this status, `fps` and `screen` from `perf`. */
  end(status: EndStatus): void;
  /** A `flow:rest`: the first one puts `session.start` with `firstScreenMs` into the buffer. */
  rest(): void;
  /**
   * A packet is made before the first `flow:rest` (the engine emits none for the start node of
   * `run()`): `session.start`, without `firstScreenMs`, goes first into the buffer.
   */
  announce(): void;
  /**
   * Background → `session.background`, the trail is written and a flush asked; resume within
   * `backgroundSeconds` → `session.resume`, after it the old session ends `exited` and a new one
   * starts.
   */
  changed: GameHooks["lifecycle:changed"];
  /** Writes the trail when the last write is 10 s old. */
  touch(): void;
  /** An error was seen: the trail says so at once. */
  markError(): void;
};

/** The modules sessions use. */
type SessionsDeps = {
  records: RecordsApi;
  identity: IdentityApi;
  perf: PerfApi;
  transport: TransportApi;
};

/** `peakMb` and `reason` of `session.end`: no honest source until the shell reports them (N-2, N-3). */
// oxlint-disable-next-line unicorn/no-null -- the wire value of a field the shell cannot report yet
const notReported = Object.freeze({ peakMb: null, reason: null });

/** The trail is written at most this often, besides its fixed moments. */
const trailEveryMs = 10_000;

/**
 * Builds the sessions module.
 *
 * @param scope - The module scope.
 * @param deps - The modules it uses.
 * @returns The sessions module.
 */
export function createSessionsApi(scope: Scope, deps: SessionsDeps): SessionsApi {
  const { state, seams, config } = scope;
  const { records, identity, perf, transport } = deps;

  const trailOf = (session: SessionState): Trail => ({
    id: session.id,
    start: session.startedAt,
    t: Math.round(seams.ticks() - session.startedTicks) / 1000,
    background: session.background,
    error: session.error,
    kept: session.kept
  });

  const save = () => {
    if (state.session === undefined) return;
    writeTrail(scope, trailOf(state.session));
    state.trailAt = seams.ticks();
  };

  const announce = (firstScreen: boolean) => {
    const session = state.session;
    if (session === undefined || session.announced) return;
    session.announced = true;
    const clock = state.clock?.source ?? "device";
    const fields = firstScreen ? { firstScreenMs: Math.round(seams.ticks()), clock } : { clock };
    records.add("session.start", "info", "session", fields);
  };

  const announceLate: SessionsApi["announce"] = () => {
    if (state.session === undefined || state.session.announced) return;
    const before = state.buffer.length;
    announce(false);
    const start = state.buffer.length > before ? state.buffer.pop() : undefined;
    if (start !== undefined) state.buffer.unshift(start);
  };

  const open = (player: string, previous: Trail | undefined) => {
    const sample = state.control.sample;
    const session: SessionState = {
      id: `s-${seams.random()}`.replaceAll(/[^\w-]/g, "").slice(0, 64),
      player,
      startedTicks: seams.ticks(),
      startedAt: seams.now(),
      sample,
      kept: keptAt(player, sample),
      announced: false,
      background: false,
      error: false
    };
    state.session = session;
    state.on = true;
    if (previous?.kept && session.kept) {
      records.add("session.end", "info", "session", {
        status: endStatusOf(previous),
        session: previous.id
      });
    }
    if (state.network.open) announce(false);
    save();
  };

  const begin: SessionsApi["begin"] = () => {
    if (state.session !== undefined) return;
    const previous = readTrail(scope);
    state.on = false;
    const player = state.started && state.consent ? identity.player() : undefined;
    if (player === undefined || blown(state) || !state.control.collect) {
      clearTrail(scope);
      return;
    }
    open(player, previous);
  };

  const end: SessionsApi["end"] = status => {
    if (state.session === undefined) return;
    if (state.on) {
      announceLate();
      const fps = perf.fps();
      perf.summary();
      const screen = state.screen === "" ? {} : { screen: state.screen };
      records.add("session.end", "info", "session", { status, fps, ...notReported, ...screen });
    }
    transport.pack();
    clearTrail(scope);
    state.session = undefined;
  };

  const background = (session: SessionState) => {
    if (session.background) return;
    session.background = true;
    state.backgroundAt = seams.ticks();
    announceLate();
    records.add("session.background", "info", "session", {});
    perf.summary();
    save();
    transport.flush();
  };

  const resume = (session: SessionState) => {
    if (!session.background) return;
    session.background = false;
    const away = seams.ticks() - (state.backgroundAt ?? seams.ticks());
    state.backgroundAt = undefined;
    if (away <= (config.sessions?.backgroundSeconds ?? 30) * 1000) {
      records.add("session.resume", "info", "session", {});
      save();
      return;
    }
    end("exited");
    begin();
  };

  const changed: SessionsApi["changed"] = event => {
    const session = state.session;
    if (event.reason !== "background" || session === undefined) return;
    if (event.action === "push") background(session);
    else resume(session);
  };

  return {
    begin,
    end,
    rest: () => announce(true),
    announce: announceLate,
    changed,
    touch: () => {
      if (state.session !== undefined && seams.ticks() - state.trailAt >= trailEveryMs) save();
    },
    markError: () => {
      if (state.session === undefined) return;
      state.session.error = true;
      save();
    }
  };
}

/**
 * @file game plugin — `sessions`: closes a session the trail left open, starts a session with a
 * random id, the player id and the sampling of `control`, and follows background and resume.
 */
import { keptAt } from "../../../protocol";
import { defaultBackgroundSeconds, secondMs } from "../calendar";
import { blown } from "../fuse";
import type { IdentityApi, PerfApi, RecordsApi, SessionsApi, TransportApi } from "../modules";
import { setOn } from "../state";
import { clearTrail, readTrail, type Trail, writeTrail } from "../trail";
import type { Scope, SessionState } from "../types";
import { maxTextChars } from "../wire";
import { endStatusOf } from "./status";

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

/** The id of a session is this prefix and the random text of the seam. */
const sessionIdPrefix = "s-";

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
    t: Math.round(seams.ticks() - session.startedTicks) / secondMs,
    background: session.background,
    error: session.error,
    kept: session.kept
  });

  const save = () => {
    if (state.sessions.session === undefined) return;
    writeTrail(scope, trailOf(state.sessions.session));
    state.sessions.trailAt = seams.ticks();
  };

  const announce = (firstScreen: boolean, put: RecordsApi["add"] = records.add) => {
    const session = state.sessions.session;
    if (session === undefined || session.announced) return;
    session.announced = true;
    const clock = state.clock.clock?.source ?? "device";
    const fields = firstScreen ? { firstScreenMs: Math.round(seams.ticks()), clock } : { clock };
    put("session.start", "info", "session", fields);
  };

  // A late `session.start` still goes first in the buffer.
  const announceLate: SessionsApi["announce"] = () => {
    announce(false, records.addFirst);
  };

  const open = (player: string, previous: Trail | undefined) => {
    // The new session: a random id, the player and the sampling of `control`.
    const sample = state.transport.control.sample;
    const session: SessionState = {
      id: `${sessionIdPrefix}${seams.random()}`.replaceAll(/[^\w-]/g, "").slice(0, maxTextChars),
      player,
      startedTicks: seams.ticks(),
      startedAt: seams.now(),
      sample,
      kept: keptAt(player, sample),
      announced: false,
      background: false,
      error: false
    };

    // Start collecting.
    state.sessions.session = session;
    setOn(state, true);

    // Close the session the trail left open, when both sessions are sampled in.
    if (previous?.kept && session.kept) {
      records.add("session.end", "info", "session", {
        status: endStatusOf(previous),
        session: previous.id
      });
    }

    // Announce the start once the network is open, and write the trail.
    if (state.transport.network.open) announce(false);
    save();
  };

  const begin: SessionsApi["begin"] = () => {
    if (state.sessions.session !== undefined) return;
    const previous = readTrail(scope);
    setOn(state, false);
    const canCollect = state.core.started && state.core.consent;
    const player = canCollect ? identity.player() : undefined;
    const isCollectionOff =
      player === undefined || blown(state) || !state.transport.control.collect;
    if (isCollectionOff) {
      clearTrail(scope);
      return;
    }
    open(player, previous);
  };

  const end: SessionsApi["end"] = status => {
    if (state.sessions.session === undefined) return;
    if (state.core.on) {
      announceLate();
      const fps = perf.fps();
      perf.summary();
      const screen = state.core.screen === "" ? {} : { screen: state.core.screen };
      records.add("session.end", "info", "session", { status, fps, ...notReported, ...screen });
    }
    transport.pack();
    clearTrail(scope);
    state.sessions.session = undefined;
  };

  const background = (session: SessionState) => {
    if (session.background) return;
    session.background = true;
    state.sessions.backgroundAt = seams.ticks();
    announceLate();
    records.add("session.background", "info", "session", {});
    perf.summary();
    save();
    transport.flush();
  };

  const resume = (session: SessionState) => {
    if (!session.background) return;
    session.background = false;
    const away = seams.ticks() - (state.sessions.backgroundAt ?? seams.ticks());
    state.sessions.backgroundAt = undefined;
    if (away <= (config.sessions?.backgroundSeconds ?? defaultBackgroundSeconds) * secondMs) {
      records.add("session.resume", "info", "session", {});
      save();
      return;
    }
    end("exited");
    begin();
  };

  const changed: SessionsApi["changed"] = event => {
    const session = state.sessions.session;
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
    discard: () => {
      state.sessions.session = undefined;
    },
    touch: () => {
      // The tick counter is read only with a session open.
      if (state.sessions.session === undefined) return;
      if (seams.ticks() - state.sessions.trailAt >= trailEveryMs) save();
    },
    markError: () => {
      if (state.sessions.session === undefined) return;
      state.sessions.session.error = true;
      save();
    }
  };
}

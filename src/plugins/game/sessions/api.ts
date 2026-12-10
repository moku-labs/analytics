/**
 * @file game plugin — `sessions`: closes a session the note (`trail.ts`) left open, starts a session with a
 * random id, the player id and the sampling of `control`, and follows background and resume. A
 * session's length is its time in the foreground: the ticks since its start less those in the
 * background, sent as `seconds` on `session.end` and kept in the note while in the background.
 */
import type { FieldValue } from "../../../protocol";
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

/** The id of a session is this prefix and the random text of the seam. */
const sessionIdPrefix = "s-";

/**
 * The seconds of a session in the foreground up to a tick: the ticks since its start less those
 * spent in the background, never below 0, rounded to milliseconds.
 *
 * @param session - The session.
 * @param ticks - The tick to measure at.
 * @returns The seconds.
 */
function foregroundSeconds(session: SessionState, ticks: number): number {
  return Math.round(Math.max(0, ticks - session.startedTicks - session.awayTicks)) / secondMs;
}

/**
 * The note of a session that a restart reads: its id, what it counted, the screen when there is
 * one and, written in the background, its seconds in the foreground.
 *
 * @param session - The running session.
 * @param screen - The current flow node, `""` for none.
 * @param seconds - The foreground seconds at the background, `undefined` in the foreground.
 * @returns The note.
 */
function trailOf(session: SessionState, screen: string, seconds: number | undefined): Trail {
  return {
    id: session.id,
    background: session.background,
    error: session.error,
    kept: session.kept,
    ...(seconds === undefined ? {} : { seconds }),
    ...(screen === "" ? {} : { screen })
  };
}

/**
 * The fields of the late `session.end` of a session the note left open: its status and id, the
 * screen when the note has it, and its seconds when it was killed in the background.
 *
 * @param previous - The note.
 * @returns The fields of the record.
 */
function lateEndOf(previous: Trail): { [field: string]: FieldValue } {
  const { screen, seconds } = previous;
  return {
    status: endStatusOf(previous),
    session: previous.id,
    ...(screen === undefined ? {} : { screen }),
    ...(previous.background && seconds !== undefined ? { seconds } : {})
  };
}

/**
 * Builds the sessions module.
 *
 * @param scope - The module scope.
 * @param deps - The modules it uses.
 * @param onOpen - Runs when a session opened with collection on, after its start is written: the
 *   late record of a lost GPU (`GpuApi.settle`).
 * @param onConsentOff - Runs when a start finds consent off, at the load of the save: the note of
 *   a lost GPU goes (`GpuApi.discard`), as when the switch turns off during a run.
 * @returns The sessions module.
 */
export function createSessionsApi(
  scope: Scope,
  deps: SessionsDeps,
  onOpen: () => void,
  onConsentOff: () => void
): SessionsApi {
  const { state, seams, config } = scope;
  const { records, identity, perf, transport } = deps;

  // The tick a session's length is read at: its background's while it is in the background.
  const lengthTicks = (session: SessionState): number =>
    session.background ? (state.sessions.backgroundAt ?? seams.ticks()) : seams.ticks();

  const save = () => {
    const session = state.sessions.session;
    if (session === undefined) return;
    const seconds = session.background
      ? foregroundSeconds(session, lengthTicks(session))
      : undefined;
    writeTrail(scope, trailOf(session, state.core.screen, seconds));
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
      awayTicks: 0,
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
      records.add("session.end", "info", "session", lateEndOf(previous));
    }

    // Announce the start once the network is open, and write the trail.
    if (state.transport.network.open) announce(false);
    save();

    // A record of the last run that waited for a session goes now.
    onOpen();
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

      // Only consent off forgets a lost GPU: the server's control, the fuse and a start before the
      // plugin started keep its note for a later session.
      if (state.core.started && !state.core.consent) onConsentOff();
      return;
    }
    open(player, previous);
  };

  const end: SessionsApi["end"] = status => {
    const session = state.sessions.session;
    if (session === undefined) return;

    // Write the record of the end, when collecting is on.
    if (state.core.on) {
      announceLate();
      perf.summary();

      // The length stops at the background when the session ends in it.
      const screen = state.core.screen === "" ? {} : { screen: state.core.screen };
      const seconds = foregroundSeconds(session, lengthTicks(session));
      records.add("session.end", "info", "session", { status, ...screen, seconds });
    }
    transport.pack();
    clearTrail(scope);

    // Reset the session state: no open session, no background to count away time from.
    state.sessions.session = undefined;
    state.sessions.backgroundAt = undefined;
    state.sessions.backgroundNow = undefined;
  };

  const background = (session: SessionState) => {
    if (session.background) return;
    session.background = true;
    state.sessions.backgroundAt = seams.ticks();
    state.sessions.backgroundNow = seams.now();
    announceLate();
    records.add("session.background", "info", "session", {});
    perf.summary();
    save();
    transport.flush();
  };

  const resume = (session: SessionState) => {
    if (!session.background) return;

    // Away: the larger of the tick and the device-clock differences; a clock that went back is no
    // time away, and a tick counter that stood still while the phone slept is caught by the clock.
    const ticks = seams.ticks();
    const ticksAway = Math.max(0, ticks - (state.sessions.backgroundAt ?? ticks));
    const now = seams.now();
    const clockAway = Math.max(0, now - (state.sessions.backgroundNow ?? now));
    const limit = (config.sessions?.backgroundSeconds ?? defaultBackgroundSeconds) * secondMs;

    // Away too long: the session ended at its background, and a new one begins.
    if (Math.max(ticksAway, clockAway) > limit) {
      end("exited");
      begin();
      return;
    }

    // Back in time: the time away leaves the length, and the session goes on.
    session.background = false;
    session.awayTicks += ticksAway;
    state.sessions.backgroundAt = undefined;
    state.sessions.backgroundNow = undefined;
    records.add("session.resume", "info", "session", {});
    save();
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
    markError: () => {
      if (state.sessions.session === undefined) return;
      state.sessions.session.error = true;
      save();
    }
  };
}

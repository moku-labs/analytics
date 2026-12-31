/**
 * @file game plugin — `sessions`: closes a session the note (`trail.ts`) left open, starts a session with a
 * random id, the player id and the sampling of `control`, and follows background and resume. A
 * session's length is its time in the foreground: the ticks since its start less those in the
 * background, sent as `seconds` on `session.end` and kept in the note while in the background.
 * `state`, the text of the game's function (`state-text.ts`), goes on a `session.start` that is not
 * late and, built at every background, into the note and onto an end in that background: the own
 * end and the late end of a session killed there. A session that begins while the engine's pause
 * reasons hold `"background"` begins in the background: its note says so, with no record and no
 * packet, and no start of that run carries `firstScreenMs`.
 */
import type { Lifecycle } from "@moku-labs/game";
import { lifecyclePlugin } from "@moku-labs/game";
import type { FieldValue } from "../../../protocol";
import { keptAt } from "../../../protocol";
import { holdsPlayer } from "../../../protocol/context";
import { defaultBackgroundSeconds, secondMs } from "../calendar";
import { blown } from "../fuse";
import type {
  ClockApi,
  GuardApi,
  IdentityApi,
  PerfApi,
  RecordsApi,
  SessionsApi,
  TransportApi
} from "../modules";
import { setOn } from "../state";
import { stateTextOf } from "../state-text";
import { clearTrail, readTrail, type Trail, writeTrail } from "../trail";
import type { GameContext, Scope, SessionState } from "../types";
import { maxTextChars } from "../wire";
import { endStatusOf } from "./status";

/** The modules sessions use. */
type SessionsDeps = {
  guard: GuardApi;
  records: RecordsApi;
  identity: IdentityApi;
  perf: PerfApi;
  transport: TransportApi;
  clock: ClockApi;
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
 * one and, written in the background, its seconds in the foreground and the state text of that
 * background. The text is kept only in the background (`backgroundState`), so a note written in
 * the foreground carries none.
 *
 * @param session - The running session.
 * @param screen - The current flow node, `""` for none.
 * @param seconds - The foreground seconds at the background, `undefined` in the foreground.
 * @param state - The state text of the current background, `undefined` for none.
 * @param at - The device wall clock in milliseconds at the write.
 * @returns The note.
 */
function trailOf(
  session: SessionState,
  screen: string,
  seconds: number | undefined,
  state: string | undefined,
  at: number
): Trail {
  return {
    id: session.id,
    background: session.background,
    error: session.error,
    kept: session.kept,
    at,
    ...(seconds === undefined ? {} : { seconds }),
    ...(screen === "" ? {} : { screen }),
    ...(state === undefined ? {} : { state })
  };
}

/**
 * The fields of the late `session.end` of a session the note left open: its status and id, the
 * screen when the note has it, and, when it was killed in the background, its seconds and the
 * state text of that background unless the text holds the new session's player id. `ago` is the
 * seconds from the last write of the note to the new session's start, worked out as `held` of a
 * queued packet is: absent for a note with no time of its write and for a device clock that went
 * back since.
 *
 * @param previous - The note.
 * @param player - The player id of the session that begins.
 * @param startedAt - The device wall clock in milliseconds at the start of the session that begins.
 * @returns The fields of the record.
 */
function lateEndOf(
  previous: Trail,
  player: string,
  startedAt: number
): { [field: string]: FieldValue } {
  const { screen, seconds, state, at } = previous;
  const keptLength = previous.background && seconds !== undefined;
  const keptState = previous.background && state !== undefined && !holdsPlayer(state, player);
  const keptAgo = at !== undefined && startedAt >= at;
  return {
    status: endStatusOf(previous),
    session: previous.id,
    ...(screen === undefined ? {} : { screen }),
    ...(keptLength ? { seconds } : {}),
    ...(keptState ? { state } : {}),
    ...(keptAgo ? { ago: Math.round(startedAt - at) / secondMs } : {})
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
  const { guard, records, identity, perf, transport, clock } = deps;

  // The tick a session's length is read at: its background's while it is in the background.
  const lengthTicks = (session: SessionState): number =>
    session.background ? (state.sessions.backgroundAt ?? seams.ticks()) : seams.ticks();

  // Whether the engine's pause reasons hold the background now. No host, a host without `require`
  // and a lifecycle without `reasons` read as the foreground; so does a throw, which `guard` counts.
  const isAway = (): boolean =>
    guard.read(
      "reasons",
      () => {
        const host: Partial<GameContext> | undefined = scope.host;
        const lifecycle: Partial<Lifecycle.Api> | undefined = host?.require?.(lifecyclePlugin);
        return lifecycle?.reasons?.().includes("background") ?? false;
      },
      () => false
    );

  const save = () => {
    const session = state.sessions.session;
    if (session === undefined) return;
    const seconds = session.background
      ? foregroundSeconds(session, lengthTicks(session))
      : undefined;
    const note = trailOf(
      session,
      state.core.screen,
      seconds,
      state.sessions.backgroundState,
      seams.now()
    );
    writeTrail(scope, note);
  };

  // The state of a start: the game's function is called only when the record would be taken.
  const stated = (session: SessionState, name: string): { state?: string } => {
    if (!records.accepts(name)) return {};
    const text = stateTextOf(scope, session.player, clock.now);
    return text === undefined ? {} : { state: text };
  };

  const announce = (firstScreen: boolean, late = false) => {
    const session = state.sessions.session;
    if (session === undefined || session.announced) return;

    session.announced = true;

    // The fields of the start: the clock's source, and the first screen's time when there is one.
    // The ticks count from the launch, so after a launch in the background they hold the wait.
    const source = state.clock.clock?.source ?? "device";
    const fields =
      firstScreen && !state.sessions.launchedAway
        ? { firstScreenMs: Math.round(seams.ticks()), clock: source }
        : { clock: source };

    // A late `session.start` still goes first in the buffer, and carries no state.
    if (late) {
      records.addFirst("session.start", "info", "session", fields);
      return;
    }
    records.add("session.start", "info", "session", {
      ...fields,
      ...stated(session, "session.start")
    });
  };

  const announceLate: SessionsApi["announce"] = () => {
    announce(false, true);
  };

  const open = (player: string, previous: Trail | undefined, away: boolean) => {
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
      background: away,
      error: false
    };

    // Begun in the background: the time away counts from now, and no event of it will come.
    if (away) {
      state.sessions.launchedAway = true;
      state.sessions.backgroundAt = session.startedTicks;
      state.sessions.backgroundNow = session.startedAt;
    }

    // Start collecting.
    state.sessions.session = session;
    setOn(state, true);

    // Close the session the trail left open, when both sessions are sampled in.
    if (previous?.kept && session.kept) {
      records.add("session.end", "info", "session", lateEndOf(previous, player, session.startedAt));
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

    // Read before the fuse is checked: a throw here may be the failure that blows it.
    const away = player !== undefined && isAway();
    const isCollectionOff =
      player === undefined || blown(state) || !state.transport.control.collect;

    if (isCollectionOff) {
      clearTrail(scope);

      // Only consent off forgets a lost GPU: the server's control, the fuse and a start before the
      // plugin started keep its note for a later session.
      if (state.core.started && !state.core.consent) onConsentOff();
      return;
    }
    open(player, previous, away);
  };

  const end: SessionsApi["end"] = status => {
    const session = state.sessions.session;
    if (session === undefined) return;

    // Write the record of the end, when collecting is on.
    if (state.core.on) {
      announceLate();
      perf.summary();

      // The length and the state stop at the background when the session ends in it: an end makes
      // no call of the game's function.
      const screen = state.core.screen === "" ? {} : { screen: state.core.screen };
      const seconds = foregroundSeconds(session, lengthTicks(session));
      const text = state.sessions.backgroundState;
      const stateOfEnd = session.background && text !== undefined ? { state: text } : {};
      records.add("session.end", "info", "session", { status, ...screen, seconds, ...stateOfEnd });
    }
    transport.pack();
    clearTrail(scope);

    // Reset the session state: no open session, no background to count away time from.
    state.sessions.session = undefined;
    state.sessions.backgroundAt = undefined;
    state.sessions.backgroundNow = undefined;
    state.sessions.backgroundState = undefined;
  };

  const background = (session: SessionState) => {
    if (session.background) return;
    session.background = true;

    // No text of an earlier background may reach this one's note.
    state.sessions.backgroundState = undefined;
    state.sessions.backgroundAt = seams.ticks();
    state.sessions.backgroundNow = seams.now();
    announceLate();
    records.add("session.background", "info", "session", {});
    perf.summary();
    save();
    transport.flush();

    // The game's function runs last: the packet is asked to go and the note holds `seconds` and
    // `screen` already, so a function that throws or is slow costs the state and nothing else.
    if (!records.accepts("session.end")) return;
    const text = stateTextOf(scope, session.player, clock.now);
    if (text === undefined) return;
    state.sessions.backgroundState = text;
    save();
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
    state.sessions.backgroundState = undefined;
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
      state.sessions.backgroundState = undefined;
    },
    markError: () => {
      if (state.sessions.session === undefined) return;
      state.sessions.session.error = true;
      save();
    }
  };
}

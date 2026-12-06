/**
 * @file game plugin — `forget`: the game asks for the history of its player id to be deleted. The
 * local part runs at once (the request is stored, the buffer, queue, trail and session are emptied,
 * the player id is removed, and a new session begins under a new id when collection is on); the
 * request itself is sent by `transport` after the first `flow:rest`. The contract is on `Api` in
 * `types.ts`; the consent value of the game's save is never written here.
 */
import { dayOf } from "../calendar";
import { emitForgotten } from "../emit";
import { storedPlayer } from "../identity/api";
import type { RecordsApi } from "../records/api";
import type { SessionsApi } from "../sessions/api";
import { clearTrail } from "../sessions/trail";
import { removeKey } from "../store";
import type { TransportApi } from "../transport/api";
import type { ForgetRequest, Scope } from "../types";
import { readRequest, saveRequest } from "./request";

/**
 * The forget module.
 */
export type ForgetApi = {
  /**
   * `forget()`: stores the request and does the local part, then asks `transport` to send it. A
   * call that cannot store one emits its reason and changes nothing.
   */
  request(): void;
  /**
   * Reads the request an earlier start left, ticks down its pause and, when the app died inside
   * the local part (the stored player id is the id to forget), finishes the local part before
   * anything is collected.
   */
  load(): void;
};

/** The modules forget uses. */
type ForgetDeps = {
  records: RecordsApi;
  sessions: SessionsApi;
  transport: TransportApi;
};

/**
 * Builds the forget module.
 *
 * @param scope - The module scope.
 * @param deps - The modules it uses.
 * @returns The forget module.
 */
export function createForgetApi(scope: Scope, deps: ForgetDeps): ForgetApi {
  const { state, config, seams } = scope;
  const { records, sessions, transport } = deps;

  // What consent going off does to what was collected, and the removal of the id itself. The id's
  // key goes last: a death in between still shows the stored id equal to the request's.
  const wipe = () => {
    transport.clear();
    records.clear();
    clearTrail(scope);
    state.session = undefined;
    state.on = false;
    removeKey(scope, "player");
    state.player = undefined;
  };

  const request: ForgetApi["request"] = () => {
    if (config.project === "") {
      wipe();
      emitForgotten(scope, { taken: false, reason: "no-project" });
      return;
    }
    // Before the start the stored request is the only place that can say one is pending.
    if ((state.started ? state.forget : readRequest(scope)) !== undefined) {
      emitForgotten(scope, { taken: false, reason: "pending" });
      return;
    }
    const id = state.player ?? storedPlayer(scope);
    if (id === undefined) {
      emitForgotten(scope, { taken: false, reason: "no-id" });
      return;
    }
    const made: ForgetRequest = {
      id,
      since: dayOf(seams.now()),
      pause: { length: 0, left: 0 },
      quietUntil: 0
    };
    state.forget = made;
    if (!saveRequest(scope)) {
      state.forget = undefined;
      emitForgotten(scope, { taken: false, reason: "storage" });
      return;
    }
    state.forgetHeld = false;
    wipe();
    if (state.started && state.consent) sessions.begin();
    transport.send();
  };

  const load: ForgetApi["load"] = () => {
    const stored = readRequest(scope);
    if (stored === undefined) return;
    state.forget = stored;
    state.forgetHeld = false;
    if (stored.pause.left > 0) {
      stored.pause = { length: stored.pause.length, left: stored.pause.left - 1 };
      state.forgetHeld = true;
      saveRequest(scope);
    }
    if (storedPlayer(scope) === stored.id) wipe();
  };

  return { request, load };
}

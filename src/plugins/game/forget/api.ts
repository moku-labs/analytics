/**
 * @file game plugin — `forget`: the game asks for the history of its player id to be deleted. The
 * local part runs at once (the request is stored, the buffer, queue, trail and session are emptied,
 * the player id is removed, and a new session begins under a new id when collection is on); the
 * request itself is sent by `transport` after the first `flow:rest`. The contract is on `Api` in
 * `types.ts`; the consent value of the game's save is never written here.
 */
import { dayOf } from "../calendar";
import { emitForgotten } from "../emit";
import type { ForgetApi, RecordsApi, SessionsApi, TransportApi } from "../modules";
import { storedPlayer } from "../player";
import { readRequest, saveRequest } from "../request";
import { removeKey } from "../store";
import { clearTrail } from "../trail";
import type { ForgetRequest, Scope } from "../types";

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

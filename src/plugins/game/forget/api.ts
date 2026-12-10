/**
 * @file game plugin — `forget`: the game asks for the history of its player id to be deleted. The
 * local part runs at once (the request is stored; the buffer, the queue, the trail, a lost GPU
 * of this run or the last one and the session are emptied; the player id is removed; and a new
 * session begins under a new id when collection is on); the request itself is sent by `transport`
 * after the first `flow:rest`. The contract is on `Api` in `types.ts`; the consent value of the
 * game's save is never written here.
 */
import { dayOf } from "../calendar";
import { emitForgotten } from "../emit";
import type {
  ForgetApi,
  GpuApi,
  IdentityApi,
  RecordsApi,
  SessionsApi,
  TransportApi
} from "../modules";
import { storedPlayer } from "../player";
import { readRequest, saveRequest } from "../request";
import { setOn } from "../state";
import { clearTrail } from "../trail";
import type { ForgetRequest, Scope } from "../types";

/** The modules forget uses. */
type ForgetDeps = {
  records: RecordsApi;
  sessions: SessionsApi;
  transport: TransportApi;
  identity: IdentityApi;
  gpu: GpuApi;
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
  const { records, sessions, transport, identity, gpu } = deps;

  // What consent going off does to what was collected, and the removal of the id itself. The id's
  // key goes last: a death in between still shows the stored id equal to the request's.
  const wipe = () => {
    transport.clear();
    records.clear();
    clearTrail(scope);
    gpu.discard();
    sessions.discard();
    setOn(state, false);
    identity.remove();
  };

  const request: ForgetApi["request"] = () => {
    // Refuse: without a project there is no server to ask, so only the local part runs.
    if (config.project === "") {
      wipe();
      emitForgotten(scope, { taken: false, reason: "no-project" });
      return;
    }

    // Refuse: one request is pending. Before the start the stored request is the only place that
    // can say so.
    const isPending = (state.core.started ? state.forget.forget : readRequest(scope)) !== undefined;
    if (isPending) {
      emitForgotten(scope, { taken: false, reason: "pending" });
      return;
    }

    // Refuse: there is no player id to delete.
    const id = state.identity.player ?? storedPlayer(scope);
    if (id === undefined) {
      emitForgotten(scope, { taken: false, reason: "no-id" });
      return;
    }

    // Make the request and store it; a storage that refuses leaves nothing half done.
    const made: ForgetRequest = {
      id,
      since: dayOf(seams.now()),
      pause: { length: 0, left: 0 },
      quietUntil: 0
    };
    state.forget.forget = made;
    if (!saveRequest(scope)) {
      state.forget.forget = undefined;
      emitForgotten(scope, { taken: false, reason: "storage" });
      return;
    }

    // Wipe what was collected, begin a new session when collecting, and send the request.
    state.forget.forgetHeld = false;
    wipe();
    if (state.core.started && state.core.consent) sessions.begin();
    transport.send();
  };

  const load: ForgetApi["load"] = () => {
    // Pick up the request the last start left.
    const stored = readRequest(scope);
    if (stored === undefined) return;
    state.forget.forget = stored;
    state.forget.forgetHeld = false;

    // A pause of failed starts holds the request and uses up one start.
    if (stored.pause.left > 0) {
      stored.pause = { length: stored.pause.length, left: stored.pause.left - 1 };
      state.forget.forgetHeld = true;
      saveRequest(scope);
    }

    // Finish the local part when the app died before the id was removed.
    if (storedPlayer(scope) === stored.id) wipe();
  };

  return { request, load };
}

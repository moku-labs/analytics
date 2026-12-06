/**
 * @file game plugin — the sending of the forget request: `POST {endpoint}/v1/forget/{project}?sig=…`
 * with `{ "v": 1, "player": id }`, after the first `flow:rest`, whatever the player's analytics
 * switch and `control.collect` say. One request at a time through `state.sending`, shared with
 * packets. It has its own pause (in starts) and quiet time, never counts against `packetsPerDay` and
 * is never held by the packets' pause or quiet time. The table of outcomes is in the delta spec
 * A6; every ending emits `analytics:forgotten` once.
 */
import { sign } from "../../../protocol";
import { dayMs, hourMs } from "../calendar";
import { emitForgotten } from "../emit";
import { blown } from "../fuse";
import type { GuardApi } from "../modules";
import { endRequest, isExpired, saveRequest } from "../request";
import type { ForgetRequest, ForgottenEvent, Scope } from "../types";
import { forgetUrl, post, type Reply } from "../wire";
import { longestPause, readForgetAnswer } from "./send";

/**
 * The sender of the forget request.
 */
export type ForgetSender = {
  /**
   * Tries to move the pending request on: in dev mode it is logged and ends; after the first rest
   * an expired one ends; a due one is sent.
   *
   * @returns Whether a request went out, so nothing else may be sent now.
   */
  send(): boolean;
};

/** What the sender needs of the transport. */
type ForgetSenderDeps = {
  /** Whether packets go to the log instead of the network. */
  devLog: () => boolean;
  /** Called after an answer: the transport goes on with the packets. */
  after: () => void;
};

/**
 * Builds the forget sender.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for the request's timer and callbacks.
 * @param deps - Whether this is a dev page, and what to do after an answer.
 * @returns The sender.
 */
export function createForgetSender(
  scope: Scope,
  guard: GuardApi,
  deps: ForgetSenderDeps
): ForgetSender {
  const { state, config, seams } = scope;

  const end = (event: ForgottenEvent) => {
    endRequest(scope);
    emitForgotten(scope, event);
  };

  const quietFor = (request: ForgetRequest, ms: number) => {
    request.quietUntil = seams.now() + ms;
    state.forgetHeld = true;
    saveRequest(scope);
  };

  const retry = (request: ForgetRequest) => {
    const length = Math.min(Math.max(1, request.pause.length * 2), longestPause);
    request.pause = { length, left: length - 1 };
    state.forgetHeld = true;
    saveRequest(scope);
  };

  const answered = (request: ForgetRequest, reply: Reply) => {
    const { status } = reply;
    if (status === 200) {
      const answer = readForgetAnswer(reply.text);
      if (answer === undefined) retry(request);
      else if (answer.taken) end({ taken: true });
      else quietFor(request, answer.quietHours * hourMs);
    } else if (status === 429) quietFor(request, hourMs);
    else if (status === 404) quietFor(request, dayMs);
    else if (status === 400 || status === 401 || status === 413) {
      end({ taken: false, reason: "refused", id: request.id });
    } else retry(request);
  };

  const settle = (request: ForgetRequest, reply?: Reply) => {
    state.sending = false;
    if (state.forget === request) {
      if (reply === undefined) retry(request);
      else answered(request, reply);
    }
    deps.after();
  };

  const send: ForgetSender["send"] = () => {
    const request = state.forget;
    if (request === undefined || !state.started || blown(state)) return false;
    if (deps.devLog()) {
      // One line, no id; the request is never sent from a dev page.
      scope.log?.info("analytics:forget", { v: 1 });
      end({ taken: false, reason: "dev" });
      return false;
    }
    if (!state.network.open) return false;
    if (isExpired(request, seams.now())) {
      end({ taken: false, reason: "expired" });
      return false;
    }
    if (state.sending || state.forgetHeld || seams.now() < request.quietUntil) return false;
    const body = JSON.stringify({ v: 1, player: request.id });
    const url = forgetUrl(config.endpoint, config.project, sign(config.key, body));
    state.sending = true;
    post(scope, guard, {
      url,
      body,
      always: true,
      done: reply => {
        settle(request, reply);
      }
    });
    return true;
  };

  return { send };
}

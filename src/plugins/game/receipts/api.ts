/**
 * @file game plugin — `receipts`: `POST {endpoint}/v1/receipt/{project}?sig=…` with
 * `{ store, product, proof }` after the first `flow:rest`, and the event `analytics:receipt` exactly
 * once per call. The proof is not stored and not logged, and the player's analytics switch is not
 * read: a check is sent with consent off. The contract is on `ReceiptsApi` in `types.ts`.
 */
import { sign } from "../../../protocol";
import { emitReceipt } from "../emit";
import { blown } from "../fuse";
import type { GuardApi } from "../modules";
import { isObject } from "../store";
import type { ReceiptEvent, ReceiptsApi, Scope } from "../types";
import { post, receiptUrl } from "../wire";

/** The verdicts a server may give. */
const verdicts: ReadonlySet<unknown> = new Set<ReceiptEvent["verdict"]>([
  "valid",
  "duplicate",
  "invalid",
  "unverified"
]);

/**
 * The verdict of a server's answer: the one in a `200` body, and `"unverified"` for anything else
 * (another status, a timeout, a network error, a body that is not a verdict).
 *
 * @param reply - The status and the body text, or nothing on a timeout or a network error.
 * @param reply.status - The HTTP status.
 * @param reply.text - The body text.
 * @returns The verdict.
 */
function verdictOf(reply?: { status: number; text: string }): ReceiptEvent["verdict"] {
  if (reply?.status !== 200) return "unverified";
  try {
    const body: unknown = JSON.parse(reply.text);
    const verdict = isObject(body) ? body.verdict : undefined;
    return verdicts.has(verdict) ? (verdict as ReceiptEvent["verdict"]) : "unverified";
  } catch {
    return "unverified";
  }
}

/**
 * Whether the input of a call has the shape the wire needs.
 *
 * @param input - What the game passed.
 * @returns Whether the store, the product and the proof are there.
 */
function isReceipt(input: unknown): input is { store: string; product: string; proof: string } {
  return (
    isObject(input) &&
    (input.store === "apple" || input.store === "google") &&
    typeof input.product === "string" &&
    typeof input.proof === "string"
  );
}

/**
 * Builds the receipts module.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for the request and its callbacks.
 * @returns The receipts module.
 */
export function createReceiptsApi(scope: Scope, guard: GuardApi): ReceiptsApi {
  const { state, config, seams } = scope;

  const canAsk = () =>
    state.core.started &&
    !blown(state) &&
    state.transport.network.open &&
    seams.now() >= state.transport.network.quietUntil;

  const check: ReceiptsApi["check"] = input => {
    // The call is answered exactly once, whatever path ends it.
    const purchase = isObject(input) && typeof input.purchase === "string" ? input.purchase : "";
    let answered = false;
    const answer = (verdict: ReceiptEvent["verdict"]) => {
      if (answered) return;
      answered = true;
      emitReceipt(scope, { purchase, verdict });
    };

    try {
      // A call the wire cannot carry, or one made too early, stays unverified.
      if (!isReceipt(input) || !canAsk()) {
        answer("unverified");
        return;
      }

      // Sign the exact body text and send it; the server's verdict answers the call.
      const body = JSON.stringify({
        store: input.store,
        product: input.product,
        proof: input.proof
      });
      const url = receiptUrl(config.endpoint, config.project, sign(config.key, body));
      post(scope, guard, {
        method: "POST",
        url,
        body,
        always: true,
        done: reply => {
          answer(verdictOf(reply));
        }
      });
    } catch (error) {
      guard.fail("receipts", error);
      answer("unverified");
    }
  };

  return { check };
}

/**
 * @file game plugin — `receipts`: `POST {endpoint}/v1/receipt/{project}?sig=…` with
 * `{ store, product, proof }` after the first `flow:rest`, and the event `analytics:receipt` exactly
 * once per call. The proof is not stored and not logged. The contract is on `ReceiptsApi` in
 * `types.ts`.
 */
import type { GameContext, ReceiptsApi } from "../types";

/**
 * Builds `app.analytics.receipts`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 7.
 */
export function createReceiptsApi(_ctx: GameContext): ReceiptsApi {
  throw new Error("not implemented");
}

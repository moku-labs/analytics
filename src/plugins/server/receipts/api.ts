/**
 * @file The receipts module (build stage 7): project, signature, rate limit, the day's receipt
 * budget, the store check, then one upsert of `receipts` keyed by the hash of the purchase id. The
 * proof is never stored or logged.
 */
import type { ReceiptsApi, ServerContext } from "../types";
import { verifyApple } from "./apple";
import { verifyGoogle } from "./google";

/**
 * A store's verdict on a proof, before the duplicate check.
 *
 * @example
 * const check: StoreCheck = { verdict: "valid", purchase: "2000000812345678" };
 */
export type StoreCheck =
  | { verdict: "valid"; purchase: string }
  | { verdict: "invalid" }
  | { verdict: "unverified" };

/**
 * The store calls, as seams so tests use fakes.
 *
 * @example
 * const fakes: Verifiers = { apple: async () => ({ verdict: "invalid" }), google: async () => ({ verdict: "unverified" }) };
 */
export type Verifiers = {
  /** Checks an Apple signed transaction. */
  apple(proof: string): Promise<StoreCheck>;
  /** Checks a Google purchase token with the service-account secret. */
  google(proof: string, product: string, serviceAccount: string): Promise<StoreCheck>;
};

/**
 * The real store calls.
 *
 * @example
 * createReceiptsApi(ctx, realVerifiers);
 */
export const realVerifiers: Verifiers = Object.freeze({ apple: verifyApple, google: verifyGoogle });

/**
 * Builds the receipts module with the given store calls.
 *
 * @param _ctx - The plugin context.
 * @param _verify - The store calls.
 * @throws {Error} Always, until build stage 7.
 */
export function createReceiptsApi(_ctx: ServerContext, _verify: Verifiers): ReceiptsApi {
  throw new Error("not implemented");
}

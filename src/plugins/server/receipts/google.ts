/**
 * @file The Google check (build stage 7): one request to the Android Publisher API with a token
 * made from the service-account secret. Any failure to check is `unverified`.
 */
import type { StoreCheck } from "./api";

/**
 * Verifies a Google purchase token and reads its order id.
 *
 * @param _proof - The purchase token the store handed the game.
 * @param _product - The product id.
 * @param _serviceAccount - The JSON of `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`.
 * @throws {Error} Always, until build stage 7.
 * @example
 * await verifyGoogle("opaque-token", "crystals.small", "{}"); // { verdict: "unverified" }: no usable service account
 */
export function verifyGoogle(
  _proof: string,
  _product: string,
  _serviceAccount: string
): Promise<StoreCheck> {
  throw new Error("not implemented");
}

/**
 * @file The Google check (build stage 7). The spec says one request to the Android Publisher API
 * with a token made from the service-account secret; that request needs the application's package
 * name, and no spec, contract or config names where it comes from (`.planning` question of the
 * stage 7 report). Until the owner answers, nothing is asked and every proof is `unverified`.
 */
import type { StoreCheck } from "./api";

/**
 * Verifies a Google purchase token and reads its order id and purchase time. Not built: the
 * package name of the application has no source, so the answer is always `unverified`, which the
 * game shows as "not verified" and never uses against the player.
 *
 * @param _proof - The purchase token the store handed the game.
 * @param _product - The product id.
 * @param _serviceAccount - The JSON of `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`.
 * @returns `unverified`.
 * @example
 * await verifyGoogle("opaque-token", "crystals.small", "{}"); // { verdict: "unverified" }
 */
export function verifyGoogle(
  _proof: string,
  _product: string,
  _serviceAccount: string
): Promise<StoreCheck> {
  return Promise.resolve({ verdict: "unverified" });
}

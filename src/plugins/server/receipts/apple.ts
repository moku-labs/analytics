/**
 * @file The Apple check (build stage 7): the signed transaction (a JWS, ES256) is verified with Web
 * Crypto against the certificate chain it carries, the root pinned to Apple Root CA G3. Any failure
 * to check is `unverified`.
 */
import type { StoreCheck } from "./api";

/**
 * Verifies an Apple signed transaction and reads its purchase id.
 *
 * @param _proof - The signed transaction the store handed the game.
 * @throws {Error} Always, until build stage 7.
 * @example
 * await verifyApple("eyJhbGciOiJFUzI1NiIs…"); // { verdict: "valid", purchase: "2000000812345678" } for a genuine one
 */
export function verifyApple(_proof: string): Promise<StoreCheck> {
  throw new Error("not implemented");
}

/**
 * @file The hash an audit row keeps of a player id instead of the id (spec 04 "Read API"): shared
 * by the audit module and the guard of the read module.
 */
import { sha256 } from "../../protocol";

/** Hex characters of the hash an audit row keeps of a player id (spec 04 "Read API"). */
const hashChars = 16;

/**
 * The first 16 hex characters of `sha256` of a player id: what an audit row holds instead of it.
 * The same id gives the same hash, so support can match a request to its audit rows.
 *
 * @param player - The exact player id.
 * @returns 16 hex characters.
 * @example
 * playerHash("Qm3x0c1bq7yJfT2aV9dKzA"); // 16 hex characters, the same for the same id
 */
export function playerHash(player: string): string {
  const digest = sha256(new TextEncoder().encode(player));
  const hex = [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, hashChars);
}

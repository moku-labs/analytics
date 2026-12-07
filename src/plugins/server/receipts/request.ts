/**
 * @file The body of a receipt request (contract 02 "Receipt"): `{ store, product, proof }`, read
 * from the bytes the signature covered. Anything else is `undefined` and the endpoint answers `400`.
 */
import type { ReceiptRequest } from "../types";

/** A product is named like the entries of a schema's `products`: 1 to 64 of `A-Z a-z 0-9 . _ / -`. */
const productPattern = /^[\w./-]{1,64}$/;

/**
 * Reads the body of a receipt request.
 *
 * @param bytes - The body as read under its byte cap.
 * @returns The request, or `undefined` when it is not JSON, not an object, the store is neither
 * `apple` nor `google`, the product is not a name or the proof is empty.
 * @example
 * readRequest(new TextEncoder().encode('{"store":"apple","product":"crystals.small","proof":"eyJ"}')); // { store: "apple", … }
 */
export function readRequest(bytes: Uint8Array): ReceiptRequest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { store, product, proof } = value as Record<string, unknown>;
  if (store !== "apple" && store !== "google") return undefined;
  if (typeof product !== "string" || !productPattern.test(product)) return undefined;
  if (typeof proof !== "string" || proof === "") return undefined;
  return { store, product, proof };
}

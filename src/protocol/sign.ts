/**
 * @file SHA-256, HMAC-SHA-256 and the bytes and text helpers, in pure synchronous TypeScript: the
 * game signs inside a synchronous path and a packaged page may have no `crypto.subtle` (D8).
 */

/**
 * SHA-256 of a byte array (FIPS 180-4).
 *
 * @param _bytes - The message.
 * @throws {Error} Always, until build stage 1.
 * @example
 * base64url(sha256(utf8("abc"))); // "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0"
 */
export function sha256(_bytes: Uint8Array): Uint8Array {
  throw new Error("not implemented");
}

/**
 * HMAC-SHA-256 of a message with a key (RFC 2104).
 *
 * @param _key - The key bytes.
 * @param _message - The message bytes.
 * @throws {Error} Always, until build stage 1.
 * @example
 * hmacSha256(utf8("key"), utf8("The quick brown fox jumps over the lazy dog")).length; // 32
 */
export function hmacSha256(_key: Uint8Array, _message: Uint8Array): Uint8Array {
  throw new Error("not implemented");
}

/**
 * The signature of a packet body: `base64url(hmacSha256(utf8(key), utf8(body)))`, no padding.
 *
 * @param _key - The project key.
 * @param _body - The exact body text.
 * @throws {Error} Always, until build stage 1.
 * @example
 * const url = `/v1/ingest/mm?sig=${sign("k3y", '{"packet":"p-1"}')}`;
 */
export function sign(_key: string, _body: string): string {
  throw new Error("not implemented");
}

/**
 * Constant-time comparison of two signatures of the same alphabet.
 *
 * @param _a - The first signature.
 * @param _b - The second signature.
 * @throws {Error} Always, until build stage 1.
 * @example
 * sameSignature("abc", "abd"); // false
 */
export function sameSignature(_a: string, _b: string): boolean {
  throw new Error("not implemented");
}

/**
 * Base64url text of a byte array, without padding.
 *
 * @param _bytes - The bytes.
 * @throws {Error} Always, until build stage 1.
 * @example
 * base64url(utf8("hi")); // "aGk"
 */
export function base64url(_bytes: Uint8Array): string {
  throw new Error("not implemented");
}

/**
 * The bytes of a base64url text, or `undefined` for bad input.
 *
 * @param _text - The base64url text, with or without padding.
 * @throws {Error} Always, until build stage 1.
 * @example
 * fromBase64url("a*b"); // undefined
 */
export function fromBase64url(_text: string): Uint8Array | undefined {
  throw new Error("not implemented");
}

/**
 * The UTF-8 bytes of a text.
 *
 * @param _text - The text.
 * @throws {Error} Always, until build stage 1.
 * @example
 * utf8("é").length; // 2
 */
export function utf8(_text: string): Uint8Array {
  throw new Error("not implemented");
}

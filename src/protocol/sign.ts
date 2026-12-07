/**
 * @file SHA-256, HMAC-SHA-256 and the bytes and text helpers, in pure synchronous TypeScript: the
 * game signs inside a synchronous path and a packaged page may have no WebCrypto (D8). Every
 * function takes junk without throwing: what is not bytes or text is read as empty.
 */

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const base64urlText = /^[\w-]*={0,2}$/;
const blockBytes = 64;

/**
 * Big-endian 32-bit words from hexadecimal text.
 *
 * @param hex - Words of 8 hex digits separated by spaces.
 * @returns A view over the words.
 */
function wordsOf(hex: string): DataView {
  const words = hex.split(" ");
  const view = new DataView(new ArrayBuffer(words.length * 4));
  for (const [index, word] of words.entries()) view.setUint32(index * 4, Number.parseInt(word, 16));
  return view;
}

// FIPS 180-4 §4.2.2 and §5.3.3.
const roundConstants = wordsOf(
  "428a2f98 71374491 b5c0fbcf e9b5dba5 3956c25b 59f111f1 923f82a4 ab1c5ed5 " +
    "d807aa98 12835b01 243185be 550c7dc3 72be5d74 80deb1fe 9bdc06a7 c19bf174 " +
    "e49b69c1 efbe4786 0fc19dc6 240ca1cc 2de92c6f 4a7484aa 5cb0a9dc 76f988da " +
    "983e5152 a831c66d b00327c8 bf597fc7 c6e00bf3 d5a79147 06ca6351 14292967 " +
    "27b70a85 2e1b2138 4d2c6dfc 53380d13 650a7354 766a0abb 81c2c92e 92722c85 " +
    "a2bfe8a1 a81a664b c24b8b70 c76c51a3 d192e819 d6990624 f40e3585 106aa070 " +
    "19a4c116 1e376c08 2748774c 34b0bcb5 391c0cb3 4ed8aa4a 5b9cca4f 682e6ff3 " +
    "748f82ee 78a5636f 84c87814 8cc70208 90befffa a4506ceb bef9a3f7 c67178f2"
);
const initialState = wordsOf(
  "6a09e667 bb67ae85 3c6ef372 a54ff53a 510e527f 9b05688c 1f83d9ab 5be0cd19"
);

/**
 * The bytes of any array buffer view, or no bytes for anything else.
 *
 * @param value - The value given as bytes.
 * @returns Its bytes.
 */
function bytesOf(value: unknown): Uint8Array {
  if (!ArrayBuffer.isView(value)) return new Uint8Array(0);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

/**
 * Two byte arrays one after the other.
 *
 * @param first - The first bytes.
 * @param second - The bytes after them.
 * @returns The joined bytes.
 */
function joined(first: Uint8Array, second: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(first.length + second.length);
  bytes.set(first);
  bytes.set(second, first.length);
  return bytes;
}

/**
 * The message padded to whole 64-byte blocks: a 1 bit, zeros, and the length in bits.
 *
 * @param bytes - The message.
 * @returns The padded message.
 */
function padded(bytes: Uint8Array): Uint8Array {
  const length = Math.ceil((bytes.length + 9) / blockBytes) * blockBytes;
  const message = new Uint8Array(length);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const view = new DataView(message.buffer);
  const bits = bytes.length * 8;
  view.setUint32(length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(length - 4, bits >>> 0);
  return message;
}

/**
 * A 32-bit word rotated right.
 *
 * @param word - The word.
 * @param by - Bits to rotate by.
 * @returns The rotated word.
 */
function rotate(word: number, by: number): number {
  return (word >>> by) | (word << (32 - by));
}

/**
 * Fills the 64-word message schedule of one block.
 *
 * @param schedule - The schedule to fill.
 * @param block - The padded message.
 * @param offset - The byte offset of the block.
 */
function fillSchedule(schedule: DataView, block: DataView, offset: number): void {
  for (let index = 0; index < 16; index += 1) {
    schedule.setUint32(index * 4, block.getUint32(offset + index * 4));
  }
  for (let index = 16; index < 64; index += 1) {
    const back15 = schedule.getUint32((index - 15) * 4);
    const back2 = schedule.getUint32((index - 2) * 4);
    const sigma0 = rotate(back15, 7) ^ rotate(back15, 18) ^ (back15 >>> 3);
    const sigma1 = rotate(back2, 17) ^ rotate(back2, 19) ^ (back2 >>> 10);
    const sum = schedule.getUint32((index - 16) * 4) + sigma0 + schedule.getUint32((index - 7) * 4);
    schedule.setUint32(index * 4, (sum + sigma1) >>> 0);
  }
}

/**
 * A copy of a view's bytes.
 *
 * @param view - The view.
 * @returns A view over a new buffer with the same bytes.
 */
function copied(view: DataView): DataView {
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return new DataView(bytes.buffer);
}

/**
 * Runs the 64 rounds of one block and adds the result to the state.
 *
 * @param state - The eight words of the hash state.
 * @param schedule - The block's message schedule.
 */
function compress(state: DataView, schedule: DataView): void {
  const work = copied(state);
  const word = (index: number): number => work.getUint32(index * 4);
  for (let round = 0; round < 64; round += 1) {
    // The working words a, b, c and e, f, g, h of FIPS 180-4 §6.2.2.
    const [w0, w1, w2] = [word(0), word(1), word(2)];
    const [w4, w5, w6, w7] = [word(4), word(5), word(6), word(7)];
    const choose = (w4 & w5) ^ (~w4 & w6);
    const sum1 = rotate(w4, 6) ^ rotate(w4, 11) ^ rotate(w4, 25);
    const extra = roundConstants.getUint32(round * 4) + schedule.getUint32(round * 4);
    const first = (w7 + sum1 + choose + extra) >>> 0;
    const majority = (w0 & w1) ^ (w0 & w2) ^ (w1 & w2);
    const second = (rotate(w0, 2) ^ rotate(w0, 13) ^ rotate(w0, 22)) + majority;
    for (let index = 7; index > 0; index -= 1) work.setUint32(index * 4, word(index - 1));
    work.setUint32(16, (work.getUint32(16) + first) >>> 0);
    work.setUint32(0, (first + second) >>> 0);
  }
  for (let index = 0; index < 8; index += 1) {
    state.setUint32(index * 4, (state.getUint32(index * 4) + word(index)) >>> 0);
  }
}

/**
 * SHA-256 of a byte array (FIPS 180-4). Anything but bytes is hashed as no bytes.
 *
 * @param bytes - The message.
 * @returns The 32-byte digest.
 * @example
 * base64url(sha256(utf8("abc"))); // "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0"
 */
export function sha256(bytes: Uint8Array): Uint8Array {
  const message = padded(bytesOf(bytes));
  const block = new DataView(message.buffer);
  const state = copied(initialState);
  const schedule = new DataView(new ArrayBuffer(64 * 4));
  for (let offset = 0; offset < message.length; offset += blockBytes) {
    fillSchedule(schedule, block, offset);
    compress(state, schedule);
  }
  return new Uint8Array(state.buffer);
}

/**
 * HMAC-SHA-256 of a message with a key (RFC 2104). A key longer than a block is hashed first.
 *
 * @param key - The key bytes.
 * @param message - The message bytes.
 * @returns The 32-byte code.
 * @example
 * hmacSha256(utf8("key"), utf8("The quick brown fox jumps over the lazy dog")).length; // 32
 */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const keyBytes = bytesOf(key);
  const block = new Uint8Array(blockBytes);
  block.set(keyBytes.length > blockBytes ? sha256(keyBytes) : keyBytes);
  const innerPad = block.map(byte => byte ^ 0x36);
  const outerPad = block.map(byte => byte ^ 0x5c);
  return sha256(joined(outerPad, sha256(joined(innerPad, bytesOf(message)))));
}

/**
 * The signature of a packet body: `base64url(hmacSha256(utf8(key), utf8(body)))`, no padding.
 *
 * @param key - The project key.
 * @param body - The exact body text.
 * @returns The signature the ingest URL carries.
 * @example
 * const url = `/v1/ingest/mm?sig=${sign("k3y", '{"packet":"p-1"}')}`;
 */
export function sign(key: string, body: string): string {
  return base64url(hmacSha256(utf8(key), utf8(body)));
}

/**
 * Constant-time comparison of two signatures of the same alphabet: the time does not depend on
 * where they differ. Anything but two strings is not the same.
 *
 * @param a - The first signature.
 * @param b - The second signature.
 * @returns Whether they are the same text.
 * @example
 * if (!sameSignature(sign(key, body), query.sig)) return new Response(null, { status: 401 });
 */
export function sameSignature(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (a.codePointAt(index) ?? 0) ^ (b.codePointAt(index) ?? 0);
  }
  return difference === 0;
}

/**
 * Base64url text of a byte array, without padding.
 *
 * @param bytes - The bytes.
 * @returns The text.
 * @example
 * base64url(utf8("hi")); // "aGk"
 */
export function base64url(bytes: Uint8Array): string {
  const source = bytesOf(bytes);
  const whole = new Uint8Array(Math.ceil(source.length / 3) * 3);
  whole.set(source);
  const view = new DataView(whole.buffer);
  let text = "";
  for (let offset = 0; offset < whole.length; offset += 3) {
    const chunk = (view.getUint16(offset) << 8) | view.getUint8(offset + 2);
    for (const shift of [18, 12, 6, 0]) text += alphabet.charAt((chunk >> shift) & 63);
  }
  return text.slice(0, Math.ceil((source.length * 4) / 3));
}

/**
 * The bytes of a base64url text, or `undefined` for bad input: a character outside the alphabet,
 * padding that is not at the end, or a length no byte array has.
 *
 * @param text - The base64url text, with or without padding.
 * @returns The bytes, or `undefined`.
 * @example
 * fromBase64url("a*b"); // undefined
 */
export function fromBase64url(text: string): Uint8Array | undefined {
  if (typeof text !== "string" || !base64urlText.test(text)) return undefined;
  const body = text.replace(/=+$/, "");
  const paddedWrong = body.length !== text.length && text.length % 4 !== 0;
  if (body.length % 4 === 1 || paddedWrong) return undefined;
  const bytes = new Uint8Array(Math.floor((body.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const character of body) {
    buffer = (buffer << 6) | alphabet.indexOf(character);
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    bytes[index] = (buffer >> bits) & 255;
    index += 1;
  }
  return bytes;
}

/**
 * Appends the UTF-8 bytes of one code point.
 *
 * @param bytes - The bytes so far.
 * @param point - The code point.
 */
function pushCodePoint(bytes: number[], point: number): void {
  if (point < 128) {
    bytes.push(point);
    return;
  }
  if (point < 2048) {
    bytes.push(0xc0 | (point >> 6), 0x80 | (point & 63));
    return;
  }
  if (point < 65_536) {
    bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
    return;
  }
  bytes.push(
    0xf0 | (point >> 18),
    0x80 | ((point >> 12) & 63),
    0x80 | ((point >> 6) & 63),
    0x80 | (point & 63)
  );
}

/**
 * The UTF-8 bytes of a text, as `TextEncoder` gives them: a lone surrogate becomes U+FFFD.
 * Anything but a string is read as `""`.
 *
 * @param text - The text.
 * @returns The bytes.
 * @example
 * utf8("é").length; // 2
 */
export function utf8(text: string): Uint8Array {
  const source = typeof text === "string" ? text : "";
  const bytes: number[] = [];
  // A string iterates by code point; a lone surrogate comes as one unit of 0xD800 to 0xDFFF.
  for (const character of source) {
    const point = character.codePointAt(0) ?? 0;
    pushCodePoint(bytes, point >= 55_296 && point < 57_344 ? 65_533 : point);
  }
  return Uint8Array.from(bytes);
}

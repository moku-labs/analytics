import { describe, expect, it } from "vitest";
import {
  base64url,
  fromBase64url,
  hmacSha256,
  sameSignature,
  sha256,
  sign,
  utf8
} from "../../sign";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const bytesOf = (value: number, length: number): Uint8Array => new Uint8Array(length).fill(value);
const text = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(new TextEncoder().encode(value));

describe("sha256: equals the FIPS 180-4 vectors", () => {
  // Catches a wrong round constant, a wrong padding (the 56-byte message needs two blocks) and a
  // state that is not carried from one block to the next (the 1 000 000-byte message).
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    [
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    ],
    ["a".repeat(1_000_000), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"]
  ])("sha256 of a %#th message", (message, digest) => {
    expect(hex(sha256(text(message)))).toBe(digest);
  });
});

describe("hmacSha256: equals the RFC 4231 vectors", () => {
  const keyOf25 = Uint8Array.from({ length: 25 }, (_, index) => index + 1);
  // Catches a wrong ipad/opad, a key longer than the block that is not hashed first, and a key
  // shorter than the block that is not padded with zeros.
  it.each([
    [
      "1: a short key",
      bytesOf(0x0b, 20),
      text("Hi There"),
      "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
    ],
    [
      "2: a key shorter than the output",
      text("Jefe"),
      text("what do ya want for nothing?"),
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    ],
    [
      "3: 50 bytes of data",
      bytesOf(0xaa, 20),
      bytesOf(0xdd, 50),
      "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"
    ],
    [
      "4: a 25-byte key",
      keyOf25,
      bytesOf(0xcd, 50),
      "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b"
    ],
    [
      "6: a key larger than the block",
      bytesOf(0xaa, 131),
      text("Test Using Larger Than Block-Size Key - Hash Key First"),
      "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
    ],
    [
      "7: a key and data larger than the block",
      bytesOf(0xaa, 131),
      text(
        "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
      ),
      "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2"
    ]
  ])("case %s", (_, key, data, mac) => {
    expect(hex(hmacSha256(key, data))).toBe(mac);
  });

  it("case 5: the first 128 bits of a truncated output", () => {
    const mac = hmacSha256(bytesOf(0x0c, 20), text("Test With Truncation"));
    expect(hex(mac.subarray(0, 16))).toBe("a3b6167473100ee06e0c796c2955552b");
  });
});

describe("sign: equals crypto.subtle HMAC for the same key and body", () => {
  // Catches a key or body read as UTF-16 or Latin-1 instead of UTF-8, and a padded or
  // standard-alphabet base64 that the server would not match.
  it.each([
    ["k3y", '{"packet":"p-1"}'],
    ["ключ-проекта", JSON.stringify({ packet: "p-2", message: "é ü 🎮  " })],
    ["k", ""],
    ["k".repeat(100), "x".repeat(5000)]
  ])("key %#", async (key, body) => {
    const subtleKey = await crypto.subtle.importKey(
      "raw",
      text(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const expected = await crypto.subtle.sign("HMAC", subtleKey, text(body));
    expect(sign(key, body)).toBe(Buffer.from(expected).toString("base64url"));
  });
});

describe("sameSignature", () => {
  // Catches a comparison that stops at the shorter string (a prefix would pass).
  it("is true only for the same text, and false for a prefix", () => {
    expect(sameSignature("aGk-_x", "aGk-_x")).toBe(true);
    expect(sameSignature("aGk-_x", "aGk-_y")).toBe(false);
    expect(sameSignature("aGk", "aGk-_x")).toBe(false);
    expect(sameSignature("aGk-_x", "aGk")).toBe(false);
  });
});

describe("base64url, fromBase64url and utf8", () => {
  // Catches a wrong tail of 1 or 2 bytes, '+' and '/' instead of '-' and '_', and padding.
  it("base64url equals Buffer's base64url for every tail length, and reads back", () => {
    for (let length = 0; length <= 6; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => 250 - index * 37);
      const encoded = base64url(bytes);
      expect(encoded).toBe(Buffer.from(bytes).toString("base64url"));
      expect(fromBase64url(encoded)).toEqual(bytes);
    }
  });

  // Catches a decoder that turns junk into bytes the server then trusts.
  it("fromBase64url is undefined for a bad character or a length that cannot be", () => {
    expect(fromBase64url("a*b")).toBeUndefined();
    expect(fromBase64url("aGk+")).toBeUndefined();
    expect(fromBase64url("aGkab")).toBeUndefined();
    expect(fromBase64url("a=Gk")).toBeUndefined();
    expect(fromBase64url("aGk=")).toEqual(text("hi"));
  });

  // Catches a hand-written encoder that is wrong for 2-, 3- and 4-byte characters or a lone
  // surrogate, which would sign other bytes than the ones sent.
  it("utf8 equals TextEncoder, a lone surrogate included", () => {
    const sample = "a é ✓ 🎮 \uD800 z \uDC00";
    expect(utf8(sample)).toEqual(new TextEncoder().encode(sample));
  });
});

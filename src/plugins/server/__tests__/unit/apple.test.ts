// The Apple check on a chain made for the tests (a root, an intermediate and a leaf, with Apple's
// marker extensions) and on Apple's real root and intermediate certificates. No real signed
// transaction is recorded here: the real chain's leaf is signed by Apple's private key.
import { describe, expect, it } from "vitest";
import { base64url, utf8 } from "../../../../protocol";
import { appleRootSha256, isSignedBy, verifyApple } from "../../receipts/apple";
import { parseCertificate, rawSignature } from "../../receipts/der";
import {
  appleIntermediate,
  appleRoot,
  intermediateAlien,
  leaf,
  leafAlien,
  leafKey,
  leafPlain,
  plainKey,
  testIntermediate,
  testRoot
} from "../fixtures/receipts/chain";

const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), character => character.codePointAt(0) ?? 0);

/** SHA-256 of a certificate, hex: what the check pins. */
async function fingerprint(certificate: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", fromBase64(certificate));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

const encode = (value: unknown) => base64url(utf8(JSON.stringify(value)));

/** A transaction signed with a PKCS#8 key, ES256, its header carrying `chain`. */
async function transaction(
  keyBase64: string,
  chain: string[],
  payload: Record<string, unknown> = {},
  header: Record<string, unknown> = {}
): Promise<string> {
  const input = `${encode({ alg: "ES256", x5c: chain, ...header })}.${encode({
    transactionId: "2000000812345678",
    purchaseDate: 1_796_385_600_000,
    bundleId: "studio.kitto.memorymissing",
    productId: "pack.small",
    ...payload
  })}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64(keyBase64),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

const chain = [leaf, testIntermediate, testRoot];

/** What the game's project expects of a transaction: its two app ids and the product asked. */
const expected = {
  apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"],
  product: "pack.small"
};

/** A genuine transaction whose payload was swapped after it was signed. */
async function tampered(): Promise<string> {
  const proof = await transaction(leafKey, chain);
  const [head = "", , tail = ""] = proof.split(".");
  return `${head}.${encode({ transactionId: "9", purchaseDate: 1 })}.${tail}`;
}

describe("receipts: the Apple root", () => {
  // Catches a typo in the pinned fingerprint: every iOS proof would be `invalid`.
  it("is the SHA-256 of Apple Root CA - G3 as Apple publishes it", async () => {
    expect(await fingerprint(appleRoot)).toBe(appleRootSha256);
  });

  // Catches a reader that cannot read a real Apple certificate (P-384, ecdsa-with-SHA384, Apple's
  // own extensions) and a signature check that runs the wrong way round.
  it("reads Apple's intermediate and finds it signed by the root, not the root by it", async () => {
    const intermediate = parseCertificate(fromBase64(appleIntermediate));
    const root = parseCertificate(fromBase64(appleRoot));
    expect(intermediate.extensions).toContain("1.2.840.113635.100.6.2.1");
    expect(intermediate.algorithm).toBe("1.2.840.10045.4.3.3");
    expect(intermediate.curve).toEqual({ name: "P-384", size: 48 });
    expect(await isSignedBy(intermediate, root)).toBe(true);
    expect(await isSignedBy(root, intermediate)).toBe(false);
  });
});

describe("receipts: an Apple transaction", () => {
  // Catches a chain that is not followed to the pin, a payload read from the wrong place, and a
  // genuine transaction refused.
  it("is valid with its transaction id and purchase date when the chain ends in the pinned root", async () => {
    const proof = await transaction(leafKey, chain);
    expect(await verifyApple(proof, expected, await fingerprint(testRoot))).toEqual({
      verdict: "valid",
      purchase: "2000000812345678",
      purchasedAt: 1_796_385_600_000
    });
  });

  // Catches a pin that is not compared: a chain made by anyone would be accepted.
  it("is invalid when the chain ends in another root than Apple's", async () => {
    const proof = await transaction(leafKey, chain);
    expect(await verifyApple(proof, expected)).toEqual({ verdict: "invalid" });
  });

  // Each row is a forgery or a malformed proof that must not be accepted; each names the check
  // whose removal lets it through.
  it.each([
    ["a payload changed after signing", tampered],
    ["a signature made by another key than the leaf's", () => transaction(plainKey, chain)],
    [
      "a leaf without Apple's marker",
      () => transaction(plainKey, [leafPlain, testIntermediate, testRoot])
    ],
    [
      "a leaf that the intermediate did not sign",
      () => transaction(plainKey, [leafAlien, testIntermediate, testRoot])
    ],
    ["a chain without its root", () => transaction(leafKey, [leaf, testIntermediate])],
    [
      "an intermediate that the root did not sign",
      () => transaction(leafKey, [leaf, intermediateAlien, testRoot])
    ],
    ["another algorithm", () => transaction(leafKey, chain, {}, { alg: "HS256" })],
    ["no chain", () => transaction(leafKey, chain, {}, { x5c: undefined })],
    [
      "a payload with no transaction id",
      () => transaction(leafKey, chain, { transactionId: undefined })
    ],
    [
      "a payload with a purchase date that is text",
      () => transaction(leafKey, chain, { purchaseDate: "2026-12-04" })
    ],
    ["a text that is not a JWS", async () => "not-a-jws"],
    ["an empty text", async () => ""],
    ["a JWS with a fourth part", async () => `${await transaction(leafKey, chain)}.x`]
  ])("is invalid for %s", async (_name, make) => {
    const proof = await make();
    expect(await verifyApple(proof, expected, await fingerprint(testRoot))).toEqual({
      verdict: "invalid"
    });
  });
});

describe("receipts: an Apple transaction of this game and this product", () => {
  const valid = {
    verdict: "valid",
    purchase: "2000000812345678",
    purchasedAt: 1_796_385_600_000
  };

  // Catches a bundle id that is not compared (any app's genuine purchase accepted), and one
  // compared with the first id only (the debug build's purchases refused).
  it("refuses a genuine transaction of another bundle id and accepts one of the second id", async () => {
    const root = await fingerprint(testRoot);
    const alien = await transaction(leafKey, chain, { bundleId: "com.other.game" });
    expect(await verifyApple(alien, expected, root)).toEqual({ verdict: "invalid" });
    const debug = await transaction(leafKey, chain, {
      bundleId: "studio.kitto.memorymissing.debug"
    });
    expect(await verifyApple(debug, expected, root)).toEqual(valid);
  });

  // Catches a product that is not compared: a cheap product's proof would buy a dear one.
  it("refuses a genuine transaction of another product", async () => {
    const root = await fingerprint(testRoot);
    const cheap = await transaction(leafKey, chain, { productId: "pack.tiny" });
    expect(await verifyApple(cheap, expected, root)).toEqual({ verdict: "invalid" });
  });

  // Catches a missing field that passes, or a field of another type compared as text.
  it.each([
    ["no bundle id", { bundleId: undefined }],
    ["no product id", { productId: undefined }],
    ["a bundle id that is not text", { bundleId: 7 }],
    ["a product id that is not text", { productId: ["pack.small"] }]
  ])("refuses a genuine transaction with %s", async (_name, payload) => {
    const proof = await transaction(leafKey, chain, payload);
    expect(await verifyApple(proof, expected, await fingerprint(testRoot))).toEqual({
      verdict: "invalid"
    });
  });
});

describe("receipts: ECDSA signatures from DER", () => {
  // Catches the padding of short numbers: about one signature in 256 has an `r` or `s` a byte short,
  // and one in 2 a leading zero byte for the sign, so a reader that assumes 32 bytes refuses real
  // proofs at random.
  it("pads a short number on the left and drops the sign byte", () => {
    const der = Uint8Array.from([0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x02, 0x00, 0x80]);
    const raw = rawSignature(der, 32);
    expect(raw).toHaveLength(64);
    expect(raw[31]).toBe(1);
    expect(raw[63]).toBe(0x80);
    expect(raw.slice(0, 31).every(byte => byte === 0)).toBe(true);
  });

  it("refuses a number wider than the curve and bytes after the pair", () => {
    const wide = Uint8Array.from([0x30, 0x08, 0x02, 0x02, 0x01, 0x01, 0x02, 0x02, 0x01, 0x01]);
    expect(() => rawSignature(wide, 1)).toThrow();
    const trailing = Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02, 0x00]);
    expect(() => rawSignature(trailing, 32)).toThrow();
  });
});

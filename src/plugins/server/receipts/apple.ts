/**
 * @file The Apple check (build stage 7): the signed transaction (a JWS, ES256) is verified with Web
 * Crypto against the certificate chain it carries, the root pinned to Apple Root CA G3. The chain is
 * leaf, intermediate and root, as the App Store Server API signs it: the root must be the pinned
 * one, each certificate must be signed by the next, and the leaf and the intermediate must carry
 * Apple's marker extensions. The validity dates of the certificates are not read (a transaction is
 * signed once and checked up to 30 days later, so an expired leaf is not told from a genuine one by
 * date). The transaction must be this game's and this product's: its `bundleId` one of the
 * project's `apps`, its `productId` the product the game asked about. Any failure to check is
 * `invalid`: the check is offline, so the proof, not the store, is what failed.
 */
import { fromBase64url, utf8 } from "../../../protocol";
import type { StoreCheck, StoreExpect } from "./api";
import { type Certificate, parseCertificate, rawSignature } from "./der";

/**
 * The SHA-256 of Apple Root CA - G3 (the DER of the certificate), in hex: the one root a proof may
 * end in. Measured on 2026-12-06 from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
 * and equal to the fingerprint on Apple's page.
 *
 * @example
 * appleRootSha256.length; // 64 hex characters, the SHA-256 of Apple Root CA - G3
 */
export const appleRootSha256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";

/** The extension of Apple's intermediate for App Store receipts (Apple's WWDR certificates). */
const intermediateMarker = "1.2.840.113635.100.6.2.1";
/** The extension of the leaf that signs App Store transactions. */
const leafMarker = "1.2.840.113635.100.6.11.1";

const hashes: Readonly<Record<string, "SHA-256" | "SHA-384" | "SHA-512">> = {
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
  "1.2.840.10045.4.3.4": "SHA-512"
};

/** The certificates of a transaction's chain: the leaf, the intermediate and the root. */
const chainLength = 3;

/** The curve of the leaf that signs a transaction: ES256 is ECDSA on P-256. */
const leafCurve = "P-256";

/** The bytes of an ES256 JWS signature: `r` and `s`, 32 bytes each. */
const es256SignatureBytes = 64;

const notGenuine: StoreCheck = { verdict: "invalid" };

/**
 * The bytes of a standard base64 text, as the `x5c` of a JWS header holds a certificate.
 *
 * @param text - The base64 text.
 * @returns The bytes.
 * @throws {Error} When the text is not base64.
 */
function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), character => character.codePointAt(0) ?? 0);
}

/**
 * The lower-case hex of some bytes.
 *
 * @param buffer - The bytes.
 * @returns The hex.
 */
function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The public key of a certificate, for ECDSA verification.
 *
 * @param certificate - The certificate.
 * @returns The key.
 */
function keyOf(certificate: Certificate): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    certificate.key,
    { name: "ECDSA", namedCurve: certificate.curve.name },
    false,
    ["verify"]
  );
}

/**
 * Whether a certificate carries the signature of an issuer's key, by the hash its algorithm names.
 *
 * @param certificate - The certificate.
 * @param issuer - The certificate that should have signed it.
 * @returns Whether the signature is good; `false` for an algorithm that is not ECDSA with SHA-2.
 */
export async function isSignedBy(certificate: Certificate, issuer: Certificate): Promise<boolean> {
  const hash = hashes[certificate.algorithm];
  if (!hash) return false;
  return crypto.subtle.verify(
    { name: "ECDSA", hash },
    await keyOf(issuer),
    rawSignature(certificate.signature, issuer.curve.size),
    certificate.signed
  );
}

/**
 * Checks the chain of a transaction: three certificates, the last the pinned root, each signed by
 * the next, the leaf and the intermediate with Apple's markers.
 *
 * @param chain - The DER of the leaf, the intermediate and the root.
 * @param rootSha256 - The pinned root, hex of the SHA-256 of its DER.
 * @returns The leaf, or `undefined` when the chain is not Apple's.
 */
async function leafOfChain(
  chain: readonly Uint8Array[],
  rootSha256: string
): Promise<Certificate | undefined> {
  const [leafDer, intermediateDer, rootDer] = chain;
  if (chain.length !== chainLength || !leafDer || !intermediateDer || !rootDer) return undefined;

  // Check the root is the pinned one.
  if (hex(await crypto.subtle.digest("SHA-256", rootDer)) !== rootSha256) return undefined;

  // Check the markers and each signature, the leaf by the intermediate, the intermediate by the root.
  const leaf = parseCertificate(leafDer);
  const intermediate = parseCertificate(intermediateDer);
  if (!leaf.extensions.includes(leafMarker)) return undefined;
  if (!intermediate.extensions.includes(intermediateMarker)) return undefined;
  if (!(await isSignedBy(leaf, intermediate))) return undefined;
  const root = parseCertificate(rootDer);
  return (await isSignedBy(intermediate, root)) ? leaf : undefined;
}

/**
 * A JSON object from bytes: `undefined` when the bytes are not JSON or not an object.
 *
 * @param bytes - The bytes, or `undefined` for a base64url text that did not decode.
 * @returns The object.
 */
function objectOf(bytes: Uint8Array | undefined): Record<string, unknown> | undefined {
  if (!bytes) return undefined;
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * The checks of one transaction, throwing for any malformed part.
 *
 * @param proof - The JWS.
 * @param expected - The project's apps and the product asked about.
 * @param rootSha256 - The pinned root.
 * @returns The store's verdict.
 */
async function check(
  proof: string,
  expected: StoreExpect,
  rootSha256: string
): Promise<StoreCheck> {
  // Split the JWS into its three parts.
  const parts = proof.split(".");
  const [head, body, tail] = parts;
  if (parts.length !== 3 || head === undefined || body === undefined || tail === undefined) {
    return notGenuine;
  }

  // Read the header and walk its certificate chain to the pinned root.
  const header = objectOf(fromBase64url(head));
  const chain = header?.x5c;
  if (header?.alg !== "ES256" || !Array.isArray(chain)) return notGenuine;
  const leaf = await leafOfChain(
    chain.map(certificate => fromBase64(String(certificate))),
    rootSha256
  );
  const signature = fromBase64url(tail);
  if (leaf?.curve.name !== leafCurve || signature?.length !== es256SignatureBytes) {
    return notGenuine;
  }

  // Verify the signature with the leaf's key, then read the payload it signs.
  const signed = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    await keyOf(leaf),
    signature,
    utf8(`${head}.${body}`)
  );
  const payload = signed ? objectOf(fromBase64url(body)) : undefined;

  // Accept a payload of this game and this product that names a transaction and a purchase date.
  const bundle = payload?.bundleId;
  if (typeof bundle !== "string" || !expected.apps.includes(bundle)) return notGenuine;
  if (payload?.productId !== expected.product) return notGenuine;
  const purchase = payload.transactionId;
  const purchasedAt = payload.purchaseDate;
  if (typeof purchase !== "string" || purchase === "") return notGenuine;
  if (typeof purchasedAt !== "number" || !Number.isFinite(purchasedAt)) return notGenuine;
  return { verdict: "valid", purchase, purchasedAt };
}

/**
 * Verifies an Apple signed transaction and reads its transaction id and purchase date. A proof that
 * is not a JWS of this shape, whose chain does not end in the pinned root, whose signature does not
 * verify, whose `bundleId` is not one of `expected.apps`, whose `productId` is not
 * `expected.product`, or whose payload has no transaction id and date is `invalid`.
 *
 * @param proof - The signed transaction the store handed the game.
 * @param expected - The project's apps and the product the game asked about.
 * @param rootSha256 - The pinned root; only the tests give another.
 * @returns `valid` with the transaction id and the purchase date, or `invalid`.
 * @example
 * await verifyApple("eyJhbGciOiJFUzI1NiIs…", { apps: ["studio.kitto.memorymissing"], product: "crystals.small" }); // { verdict: "valid", purchase: "2000000812345678", purchasedAt: 1796385600000 } for a genuine one
 */
export async function verifyApple(
  proof: string,
  expected: StoreExpect,
  rootSha256: string = appleRootSha256
): Promise<StoreCheck> {
  try {
    return await check(proof, expected, rootSha256);
  } catch {
    return notGenuine;
  }
}

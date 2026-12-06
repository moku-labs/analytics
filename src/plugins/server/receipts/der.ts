/**
 * @file The small part of DER and X.509 that the Apple check needs, with no dependency: read the
 * elements of a certificate, its signed bytes, its signature, its public key and the object ids of
 * its extensions. Anything that is not the expected shape throws; the caller treats a throw as a
 * proof that is not genuine.
 */

/** One element of a DER buffer: its tag, where it starts, where its content starts and ends. */
type Element = { tag: number; start: number; content: number; end: number };

/**
 * An elliptic curve of an ECDSA key: its Web Crypto name and the byte size of one number of a
 * signature.
 *
 * @example
 * const curve: Curve = { name: "P-384", size: 48 };
 */
export type Curve = {
  /** The `namedCurve` of Web Crypto. */
  name: "P-256" | "P-384" | "P-521";
  /** Bytes in `r` or `s` of a signature made on this curve. */
  size: number;
};

/**
 * What the Apple check reads of a certificate.
 *
 * @example
 * const cert: Certificate = parseCertificate(der); // cert.extensions includes "1.2.840.113635.100.6.2.1" for an Apple intermediate
 */
export type Certificate = {
  /** The signed part (`tbsCertificate`), header included. */
  signed: Uint8Array;
  /** The OID of the signature algorithm, such as `1.2.840.10045.4.3.3` for ecdsa-with-SHA384. */
  algorithm: string;
  /** The signature: a DER `ECDSA-Sig-Value`. */
  signature: Uint8Array;
  /** The `SubjectPublicKeyInfo`, as Web Crypto imports it. */
  key: Uint8Array;
  /** The curve of the public key. */
  curve: Curve;
  /** The OIDs of the extensions. */
  extensions: string[];
};

const curves: Readonly<Record<string, Curve>> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32 },
  "1.3.132.0.34": { name: "P-384", size: 48 },
  "1.3.132.0.35": { name: "P-521", size: 66 }
};

const ecPublicKey = "1.2.840.10045.2.1";
const sequence = 0x30;
const integer = 0x02;
const bitString = 0x03;
const objectId = 0x06;
const explicitVersion = 0xa0;
const explicitExtensions = 0xa3;

/**
 * Reads the element that starts at an offset.
 *
 * @param bytes - The DER bytes.
 * @param at - The offset of the element's tag.
 * @returns The element.
 * @throws {Error} When the tag or the length is not a DER one or runs past the data.
 */
function elementAt(bytes: Uint8Array, at: number): Element {
  const tag = bytes[at];
  const first = bytes[at + 1];
  if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) {
    throw new Error("der: bad element");
  }
  let length = first;
  let content = at + 2;
  if (first >= 0x80) {
    const count = first - 0x80;
    if (count < 1 || count > 4) throw new Error("der: bad length");
    length = 0;
    for (let index = 0; index < count; index += 1) {
      length = length * 256 + (bytes[at + 2 + index] ?? Number.NaN);
    }
    content = at + 2 + count;
  }
  const end = content + length;
  if (!Number.isInteger(end) || end > bytes.length) throw new Error("der: past the data");
  return { tag, start: at, content, end };
}

/**
 * The elements inside a constructed element.
 *
 * @param bytes - The DER bytes.
 * @param parent - The constructed element.
 * @returns Its children, in order.
 * @throws {Error} When the children do not fill the parent exactly.
 */
function childrenOf(bytes: Uint8Array, parent: Element): Element[] {
  const children: Element[] = [];
  let at = parent.content;
  while (at < parent.end) {
    const child = elementAt(bytes, at);
    children.push(child);
    at = child.end;
  }
  if (at !== parent.end) throw new Error("der: children overrun");
  return children;
}

/**
 * The dotted text of an object identifier.
 *
 * @param bytes - The DER bytes.
 * @param element - An OBJECT IDENTIFIER element.
 * @returns The OID, such as `1.2.840.10045.2.1`.
 * @throws {Error} When the element is not an OID.
 */
function oidOf(bytes: Uint8Array, element: Element | undefined): string {
  if (element?.tag !== objectId) throw new Error("der: not an OID");
  const parts: number[] = [];
  let value = 0;
  for (const byte of bytes.subarray(element.content, element.end)) {
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) {
      parts.push(value);
      value = 0;
    }
  }
  const [head = 0, ...rest] = parts;
  const arcs = head < 80 ? [Math.floor(head / 40), head % 40] : [2, head - 80];
  return [...arcs, ...rest].join(".");
}

/**
 * The element at an index, which must exist and have a tag.
 *
 * @param items - The elements.
 * @param index - The index.
 * @param tag - The tag it must have.
 * @returns The element.
 * @throws {Error} When it is missing or has another tag.
 */
function need(items: readonly Element[], index: number, tag: number): Element {
  const item = items[index];
  if (item?.tag !== tag) throw new Error("der: unexpected element");
  return item;
}

/**
 * The curve of a `SubjectPublicKeyInfo`: an elliptic-curve key on a curve ECDSA verification knows.
 *
 * @param bytes - The DER bytes.
 * @param info - The `SubjectPublicKeyInfo` element.
 * @returns The curve.
 * @throws {Error} When the key is not an EC key on P-256, P-384 or P-521.
 */
function curveOf(bytes: Uint8Array, info: Element): Curve {
  const algorithm = childrenOf(bytes, need(childrenOf(bytes, info), 0, sequence));
  const curve = curves[oidOf(bytes, algorithm[1])];
  if (oidOf(bytes, algorithm[0]) !== ecPublicKey || !curve) throw new Error("der: not an EC key");
  return curve;
}

/**
 * The OIDs of the extensions of a certificate.
 *
 * @param bytes - The DER bytes.
 * @param fields - The children of `tbsCertificate`.
 * @param from - The index after which the optional fields may come.
 * @returns The extension OIDs, none when the certificate has no extensions.
 */
function extensionsOf(bytes: Uint8Array, fields: readonly Element[], from: number): string[] {
  const wrapper = fields.slice(from).find(field => field.tag === explicitExtensions);
  if (!wrapper) return [];
  const list = need(childrenOf(bytes, wrapper), 0, sequence);
  return childrenOf(bytes, list).map(extension => oidOf(bytes, childrenOf(bytes, extension)[0]));
}

/**
 * Reads a DER certificate.
 *
 * @param der - The certificate.
 * @returns What the Apple check reads of it.
 * @throws {Error} When it is not a certificate with an EC key and an ECDSA signature.
 * @example
 * const cert = parseCertificate(Uint8Array.from(atob(x5c[1]), c => c.codePointAt(0) ?? 0));
 * cert.extensions.includes("1.2.840.113635.100.6.2.1"); // true for Apple's intermediate
 */
export function parseCertificate(der: Uint8Array): Certificate {
  const root = elementAt(der, 0);
  if (root.tag !== sequence || root.end !== der.length) throw new Error("der: not a certificate");
  const parts = childrenOf(der, root);
  const signed = need(parts, 0, sequence);
  const algorithm = need(parts, 1, sequence);
  const signature = need(parts, 2, bitString);
  const fields = childrenOf(der, signed);
  const first = fields[0]?.tag === explicitVersion ? 1 : 0;
  const info = need(fields, first + 5, sequence);
  if (der[signature.content] !== 0) throw new Error("der: signature has unused bits");
  return {
    signed: der.subarray(signed.start, signed.end),
    algorithm: oidOf(der, childrenOf(der, algorithm)[0]),
    signature: der.subarray(signature.content + 1, signature.end),
    key: der.subarray(info.start, info.end),
    curve: curveOf(der, info),
    extensions: extensionsOf(der, fields, first + 6)
  };
}

/**
 * Turns a DER `ECDSA-Sig-Value` into the `r || s` bytes that Web Crypto verifies.
 *
 * @param der - The DER signature.
 * @param size - Bytes in one number, from the curve of the key that signed.
 * @returns `r` and `s`, each left-padded to `size`.
 * @throws {Error} When it is not two integers that fit.
 * @example
 * rawSignature(cert.signature, issuer.curve.size); // 96 bytes for a P-384 issuer
 */
export function rawSignature(der: Uint8Array, size: number): Uint8Array {
  const pair = elementAt(der, 0);
  if (pair.tag !== sequence || pair.end !== der.length) throw new Error("der: not a signature");
  const numbers = childrenOf(der, pair);
  if (numbers.length !== 2) throw new Error("der: not a signature");
  const raw = new Uint8Array(size * 2);
  for (const [index, number] of numbers.entries()) {
    if (number.tag !== integer) throw new Error("der: not an integer");
    let digits = der.subarray(number.content, number.end);
    while (digits.length > 0 && digits[0] === 0) digits = digits.subarray(1);
    if (digits.length > size) throw new Error("der: integer too large");
    raw.set(digits, index * size + size - digits.length);
  }
  return raw;
}

// The DER reader of the Apple receipt check: the certificate fields it reads and every shape it
// refuses. A refusal is a throw, and the caller treats a throw as a proof that is not genuine, so a
// shape that is read instead of refused is a forged proof let through.
import { describe, expect, it } from "vitest";
import { parseCertificate, rawSignature } from "../../receipts/der";

const sequence = 0x30;
const integer = 0x02;
const bitString = 0x03;
const octetString = 0x04;
const explicitVersion = 0xa0;
const explicitExtensions = 0xa3;

/** The bytes of several parts, one after the other. */
function join(parts: readonly Uint8Array[]): Uint8Array {
  return Uint8Array.from(parts.flatMap(part => [...part]));
}

/** One DER element: the tag, the length (long form from 128 bytes) and the content. */
function tlv(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  const size: number[] = [];
  for (let rest = body.length; rest > 0; rest = Math.floor(rest / 256)) size.unshift(rest % 256);
  const length = body.length < 128 ? [body.length] : [0x80 + size.length, ...size];
  return join([Uint8Array.of(tag, ...length), body]);
}

/** An OBJECT IDENTIFIER of a dotted text. */
function oid(text: string): Uint8Array {
  const [first = 0, second = 0, ...rest] = text.split(".").map(Number);
  const bytes = [40 * first + second, ...rest].flatMap(number => {
    const out = [number % 128];
    for (let value = Math.floor(number / 128); value > 0; value = Math.floor(value / 128)) {
      out.unshift((value % 128) + 128);
    }
    return out;
  });
  return tlv(0x06, Uint8Array.from(bytes));
}

const ecKey = "1.2.840.10045.2.1";
const p256 = "1.2.840.10045.3.1.7";
const p384 = "1.3.132.0.34";
const p521 = "1.3.132.0.35";

type Made = {
  version?: boolean;
  keyAlgorithm?: string;
  curve?: string;
  extensions?: Uint8Array[];
  unused?: number;
  keyBytes?: number;
  signatureBytes?: number;
};

/** A certificate with the parts `parseCertificate` reads, in the order of X.509. */
function certificate(made: Made = {}): Uint8Array {
  const algorithm = tlv(sequence, oid("1.2.840.10045.4.3.3"));
  const empty = tlv(sequence);
  const key = tlv(
    sequence,
    tlv(sequence, oid(made.keyAlgorithm ?? ecKey), oid(made.curve ?? p256)),
    tlv(bitString, Uint8Array.of(0), new Uint8Array(made.keyBytes ?? 65).fill(4))
  );
  const wrapped =
    made.extensions === undefined
      ? []
      : [
          tlv(
            explicitExtensions,
            tlv(sequence, ...made.extensions.map(extension => tlv(sequence, extension)))
          )
        ];
  const version =
    made.version === false ? [] : [tlv(explicitVersion, tlv(integer, Uint8Array.of(2)))];
  const signed = tlv(
    sequence,
    ...version,
    tlv(integer, Uint8Array.of(1)),
    algorithm,
    empty,
    empty,
    empty,
    key,
    ...wrapped
  );
  const signature = tlv(
    bitString,
    Uint8Array.of(made.unused ?? 0),
    new Uint8Array(made.signatureBytes ?? 70).fill(7)
  );
  return tlv(sequence, signed, algorithm, signature);
}

describe("parseCertificate reads a certificate", () => {
  // Catches a field read from the wrong place (the key of a certificate without a version taken
  // from the wrong field), a curve that is not looked up, an extension list that is dropped or
  // misread, an OID that is decoded wrong (the Apple intermediate is told by two of them), and a
  // signature that keeps its unused-bits byte.
  it("gives the signed part, the algorithm, the signature, the key, the curve and the extension OIDs", () => {
    const apple = "1.2.840.113635.100.6.2.1";
    const joint = "2.16.840.1.101.3.4.2.1";
    const der = certificate({ extensions: [oid(apple), oid(joint)] });
    const read = parseCertificate(der);
    expect(read.algorithm).toBe("1.2.840.10045.4.3.3");
    expect(read.extensions).toEqual([apple, joint]);
    expect(read.curve).toEqual({ name: "P-256", size: 32 });
    expect(read.signature).toEqual(new Uint8Array(70).fill(7));
    // The signed part and the key are slices of the certificate, cut at their own ends: the key
    // ends with its last byte (4), not with the extensions that follow it.
    const text = Buffer.from(der);
    expect(text.includes(Buffer.from(read.signed))).toBe(true);
    expect(read.signed[0]).toBe(sequence);
    expect(read.signed.length).toBeLessThan(der.length - 70);
    expect(text.includes(Buffer.from(read.key))).toBe(true);
    expect(read.key[0]).toBe(sequence);
    expect(read.key.at(-1)).toBe(4);
  });

  // Catches a reader that needs the optional version field (a version 1 certificate has none and
  // its key sits one field earlier), and extensions found where there are none.
  it("reads a certificate without a version, and one with no extensions", () => {
    const without = parseCertificate(certificate({ version: false }));
    expect(without.extensions).toEqual([]);
    expect(without.curve.name).toBe("P-256");
    const listed = parseCertificate(
      certificate({ version: false, extensions: [oid("2.5.29.19")] })
    );
    expect(listed.extensions).toEqual(["2.5.29.19"]);
  });

  // Catches a curve table that misses a curve Apple signs with (P-384 for its chain), and a length
  // of two bytes (a certificate over 255 bytes) read as one.
  it("knows P-384 and P-521 and reads lengths of two bytes", () => {
    expect(parseCertificate(certificate({ curve: p384 })).curve).toEqual({
      name: "P-384",
      size: 48
    });
    const large = certificate({ curve: p521, keyBytes: 133, signatureBytes: 140 });
    expect(large.length).toBeGreaterThan(300);
    expect(parseCertificate(large).curve).toEqual({ name: "P-521", size: 66 });
  });
});

/**
 * Whether the bytes are refused as a certificate, with the reason.
 *
 * @param der - The bytes.
 * @returns The refusal message, or `read` when the bytes were read.
 */
const refusal = (der: Uint8Array) => {
  try {
    parseCertificate(der);
  } catch (error) {
    return (error as Error).message;
  }
  return "read";
};

/**
 * Whether the bytes are refused as a signature of 32-byte numbers, with the reason.
 *
 * @param der - The bytes.
 * @returns The refusal message, or `read` when the bytes were read.
 */
const signatureRefusal = (der: Uint8Array) => {
  try {
    rawSignature(der, 32);
  } catch (error) {
    return (error as Error).message;
  }
  return "read";
};

/**
 * A DER `ECDSA-Sig-Value` of two integers' bytes.
 *
 * @param r - The bytes of r.
 * @param s - The bytes of s.
 * @returns The DER bytes.
 */
const pair = (r: Uint8Array, s: Uint8Array) => tlv(sequence, tlv(integer, r), tlv(integer, s));

describe("parseCertificate refuses what is not a certificate", () => {
  // Catches each shape that would be read instead of refused: no bytes, a high tag number, a
  // length form that is not DER here, a length past the data or past its parent, and trailing
  // bytes after the certificate.
  it("refuses a broken element, a length that does not fit, and bytes after the certificate", () => {
    expect(refusal(new Uint8Array())).toBe("der: bad element");
    expect(refusal(Uint8Array.of(0x1f, 0x00))).toBe("der: bad element");
    expect(refusal(Uint8Array.of(0x30))).toBe("der: bad element");
    expect(refusal(Uint8Array.of(0x30, 0x80))).toBe("der: bad length");
    expect(refusal(Uint8Array.of(0x30, 0x85, 0, 0, 0, 0, 0))).toBe("der: bad length");
    expect(refusal(Uint8Array.of(0x30, 0x82, 0x01))).toBe("der: past the data");
    expect(refusal(Uint8Array.of(0x30, 0x05, 0x01, 0x02))).toBe("der: past the data");
    expect(refusal(join([certificate(), Uint8Array.of(0)]))).toBe("der: not a certificate");
    expect(refusal(tlv(0x31, tlv(sequence)))).toBe("der: not a certificate");
    // A signed part whose last child is longer than the part itself.
    expect(
      refusal(
        Uint8Array.of(0x30, 0x0c, 0x30, 0x04, 0x02, 0x04, 0xaa, 0xbb, 0x30, 0x00, 0x03, 0x02, 0, 0)
      )
    ).toBe("der: children overrun");
  });

  // Catches a certificate with a part missing or of another type, a signature with unused bits (it
  // would shift every bit of the check), a key of another kind or on a curve ECDSA does not
  // verify here, and extensions that are not a list of OIDs.
  it("refuses a missing part, unused signature bits, a key that is not EC, and odd extensions", () => {
    expect(refusal(tlv(sequence, tlv(sequence), tlv(sequence)))).toBe("der: unexpected element");
    expect(refusal(tlv(sequence, tlv(sequence), tlv(sequence), tlv(octetString)))).toBe(
      "der: unexpected element"
    );
    expect(refusal(certificate({ unused: 1 }))).toBe("der: signature has unused bits");
    expect(refusal(certificate({ keyAlgorithm: "1.2.840.113549.1.1.1" }))).toBe(
      "der: not an EC key"
    );
    expect(refusal(certificate({ curve: "1.3.132.0.10" }))).toBe("der: not an EC key");
    expect(refusal(certificate({ extensions: [tlv(integer, Uint8Array.of(1))] }))).toBe(
      "der: not an OID"
    );
    const notAList = tlv(explicitExtensions, tlv(octetString));
    const algorithm = tlv(sequence, oid("1.2.840.10045.4.3.3"));
    const key = tlv(
      sequence,
      tlv(sequence, oid(ecKey), oid(p256)),
      tlv(bitString, Uint8Array.of(0), new Uint8Array(65))
    );
    const signed = tlv(
      sequence,
      tlv(integer, Uint8Array.of(1)),
      algorithm,
      algorithm,
      algorithm,
      algorithm,
      key,
      notAList
    );
    const odd = tlv(
      sequence,
      signed,
      algorithm,
      tlv(bitString, Uint8Array.of(0), Uint8Array.of(1))
    );
    expect(refusal(odd)).toBe("der: unexpected element");
  });
});

describe("rawSignature", () => {
  // Catches a signature whose numbers are not placed at the right end of their half (Web Crypto
  // would verify another number), a leading zero byte kept (33 bytes do not fit), and a number
  // shorter than the curve's size not padded on the left.
  it("pads r and s to the size of the curve on the left and drops a leading zero", () => {
    const r = Uint8Array.from([0, 0x81, ...new Uint8Array(31).fill(1)]);
    const s = Uint8Array.of(5, 6, 7);
    const raw = rawSignature(pair(r, s), 32);
    expect(raw).toHaveLength(64);
    expect([...raw.subarray(0, 32)]).toEqual([0x81, ...new Uint8Array(31).fill(1)]);
    expect([...raw.subarray(32)]).toEqual([...new Uint8Array(29), 5, 6, 7]);
  });

  // Catches each bad shape read as a signature: not a sequence, bytes after it, a number too many
  // or too few, an element that is not an integer, and a number wider than the curve.
  it("refuses what is not two integers that fit", () => {
    const one = Uint8Array.of(1);
    expect(signatureRefusal(tlv(0x31, tlv(integer, one), tlv(integer, one)))).toBe(
      "der: not a signature"
    );
    expect(signatureRefusal(join([pair(one, one), Uint8Array.of(0)]))).toBe("der: not a signature");
    expect(signatureRefusal(tlv(sequence, tlv(integer, one)))).toBe("der: not a signature");
    expect(
      signatureRefusal(tlv(sequence, tlv(integer, one), tlv(integer, one), tlv(integer, one)))
    ).toBe("der: not a signature");
    expect(signatureRefusal(tlv(sequence, tlv(integer, one), tlv(octetString, one)))).toBe(
      "der: not an integer"
    );
    expect(signatureRefusal(pair(one, new Uint8Array(33).fill(9)))).toBe("der: integer too large");
    expect(signatureRefusal(pair(one, one))).toBe("read");
  });
});

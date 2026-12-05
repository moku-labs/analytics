import { describe, expect, it } from "vitest";
import * as root from "../../src/index";

// The runtime names the root entry `@moku-labs/analytics` promises (spec 01 function table,
// spec 04 `keptAt`, `isCrash`, `bucketOf`, `edgeOf`). The dist greps of the peer boundaries come
// with skeleton wave 1.
const rootNames = [
  "base64url",
  "bucketOf",
  "checkPacket",
  "defaultSwitches",
  "defineSchema",
  "edgeOf",
  "emptySchema",
  "factsOf",
  "families",
  "fieldsOf",
  "fromBase64url",
  "hmacSha256",
  "isCrash",
  "isPacket",
  "keptAt",
  "limits",
  "sameSignature",
  "schemaData",
  "schemaFrom",
  "schemaProblems",
  "sha256",
  "sign",
  "utf8"
];

describe("root entry", () => {
  it("exports exactly the names of the protocol, none missing and none extra", () => {
    expect(Object.keys(root).toSorted()).toEqual(rootNames.toSorted());
  });

  it("exports every name as a defined value", () => {
    for (const [name, value] of Object.entries(root)) {
      expect(value, name).toBeDefined();
    }
  });
});

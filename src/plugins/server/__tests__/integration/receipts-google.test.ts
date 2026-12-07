// The Google check end to end with no module mock: the plugin's own `createVerifiers` with its
// default network, which the bench points at a fake Google (the `fetch` option), over the real
// local D1: the ledger rules, the 30-day rule and the cap on the apps asked.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sign } from "../../../../protocol";
import { at, type Bench, bench, project, projectKey, rows } from "./harness";

const tokenUrl = "https://oauth2.googleapis.com/token";
const publisher = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/";
const now = "2026-12-05T10:00:00Z";

let account = "";

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer
  );
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCodePoint(...der))}\n-----END PRIVATE KEY-----\n`;
  account = JSON.stringify({
    client_email: "analytics@kitto-test.iam.gserviceaccount.com",
    private_key: pem
  });
});

/**
 * A fake Google: the token endpoint gives a token, the publisher answers `reply` for every app.
 */
function fakeGoogle(reply: () => Response) {
  return vi.fn(async (url: string, _init: RequestInit) => {
    if (url === tokenUrl) {
      return Response.json({ access_token: "ya29.integration", expires_in: 3599 });
    }
    return reply();
  });
}

/** A `200` of the v2 method: a purchase of `pack.small` completed at `time`. */
const purchased = (time: string) => () =>
  Response.json({
    purchaseStateContext: { purchaseState: "PURCHASED" },
    purchaseCompletionTime: time,
    productLineItem: [{ productId: "pack.small" }]
  });

/** One Google receipt check through the plugin, the verdict read. */
async function check(test: Bench, proof: string): Promise<unknown> {
  const text = JSON.stringify({ store: "google", product: "pack.small", proof });
  const request = new Request(
    `https://analytics.test/v1/receipt/${project}?sig=${sign(projectKey, text)}`,
    { method: "POST", headers: { "content-type": "text/plain;charset=UTF-8" }, body: text }
  );
  const response = await test.app.analytics.receipts.check(test.env, request);
  return response.json();
}

describe("receipts: Google through the plugin's own store calls", () => {
  // Catches the ledger rules skipping Google (no row, or the token stored in the clear), the
  // default network not wired to the global `fetch`, and the token or the secret in the log.
  it("the same purchase token twice is valid, then duplicate, and only its hash is stored", async () => {
    const fetch = fakeGoogle(purchased("2026-12-04T09:00:00Z"));
    const test = await bench({ secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account }, fetch });
    at(now);
    const token = "opaque-purchase-token-1";
    expect(await check(test, token)).toEqual({ verdict: "valid" });
    expect(await check(test, token)).toEqual({ verdict: "duplicate" });
    const stored = await rows<{ purchase: string; store: string; seen: number }>(
      test.game,
      "SELECT purchase, store, seen FROM receipts"
    );
    expect(stored).toEqual([{ purchase: expect.any(String), store: "google", seen: 2 }]);
    expect(stored[0]?.purchase).not.toBe(token);
    // One token call for the two checks: the token is kept in the isolate.
    expect(fetch.mock.calls.filter(([url]) => url === tokenUrl)).toHaveLength(1);
    const log = JSON.stringify(test.app.log.trace());
    expect(log).not.toContain(token);
    expect(log).not.toContain("ya29.integration");
    expect(log).not.toContain("PRIVATE KEY");
  });

  // Catches the 30-day rule skipped for Google: an old purchase would be recorded.
  it("a Google purchase 31 days old is unverified and stores no receipt", async () => {
    const fetch = fakeGoogle(purchased("2026-11-04T12:00:00Z"));
    const test = await bench({ secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account }, fetch });
    at(now);
    expect(await check(test, "old-token")).toEqual({ verdict: "unverified" });
    expect(await rows(test.game, "SELECT * FROM receipts")).toEqual([]);
    // The check is counted, like any unverified one.
    expect(await rows(test.game, "SELECT name, value FROM counters")).toEqual([
      { name: "receipts.unverified", value: 1 }
    ]);
  });

  // Catches a hand-written row of many ids asking Google once per id: the row is read to 4.
  it("a row with 6 apps asks at most 4 of them", async () => {
    const fetch = fakeGoogle(() => new Response(undefined, { status: 404 }));
    const six = Array.from({ length: 6 }, (_, index) => `studio.kitto.game${index}`);
    const test = await bench({
      apps: six,
      secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account },
      fetch
    });
    at(now);
    expect(await check(test, "forged-token")).toEqual({ verdict: "invalid" });
    const asked = fetch.mock.calls.map(([url]) => url).filter(url => url.startsWith(publisher));
    expect(asked).toEqual(
      six.slice(0, 4).map(app => `${publisher}${app}/purchases/productsv2/tokens/forged-token`)
    );
  });
});

// The Google check with a fake network: the access token (a JWT signed with a key pair made here,
// exchanged once an hour), the v2 purchase call over the project's apps, and the verdicts.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fromBase64url } from "../../../../protocol";
import { verifyGoogle } from "../../receipts/google";
import type { GoogleSeams } from "../../receipts/google-token";
import type { GoogleToken } from "../../types";

const tokenUrl = "https://oauth2.googleapis.com/token";
const publisher = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const email = "analytics@kitto-test.iam.gserviceaccount.com";
const release = "studio.kitto.memorymissing";
const debug = "studio.kitto.memorymissing.debug";
const expected = { apps: [release, debug], product: "pack.small" };
const start = 1_796_472_000_000;
const completion = "2026-12-04T09:00:00.000Z";

let account = "";
let publicKey: CryptoKey;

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
  publicKey = pair.publicKey;
  const der = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer
  );
  const body = btoa(String.fromCodePoint(...der)).replaceAll(/(.{64})/g, "$1\n");
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
  account = JSON.stringify({ client_email: email, private_key: pem, private_key_id: "k1" });
});

/** One call the fake network saw. */
type Call = { url: string; init: RequestInit };

/** A `200` purchase body of the v2 method. */
function purchase(state: string, products: string[] = ["pack.small"], time = completion) {
  return {
    purchaseStateContext: { purchaseState: state },
    purchaseCompletionTime: time,
    productLineItem: products.map(productId => ({ productId }))
  };
}

/** An answer of the fake publisher: a status and a JSON body, or a text body. */
type Reply = { status: number; body?: unknown; text?: string };

/**
 * A fake network: the token endpoint answers `token` (a fresh access token each time by default),
 * the publisher answers the replies in order, one per call.
 */
function network(replies: Reply[], token: Reply | undefined = undefined) {
  const calls: Call[] = [];
  let issued = 0;
  const queue = [...replies];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url === tokenUrl) {
      issued += 1;
      const answer = token ?? {
        status: 200,
        body: { access_token: `ya29.t${issued}`, expires_in: 3599 }
      };
      return new Response(answer.text ?? JSON.stringify(answer.body), { status: answer.status });
    }
    const reply = queue.shift() ?? { status: 500 };
    return new Response(reply.text ?? JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
  const tokenCalls = () => calls.filter(call => call.url === tokenUrl);
  const purchaseCalls = () => calls.filter(call => call.url.startsWith(publisher));
  return { fetch, calls, tokenCalls, purchaseCalls };
}

/** The seams of one isolate: a clock the test moves, a cache, a deadline far ahead. */
function isolate(fetch: GoogleSeams["fetch"]) {
  const clock = { now: start };
  let cached: GoogleToken | undefined;
  const warn = vi.fn();
  const seams = (deadline = clock.now + 5000): GoogleSeams => ({
    fetch,
    now: () => clock.now,
    cache: { get: () => cached, set: value => (cached = value) },
    deadline,
    warn
  });
  return { seams, warn, clock, cached: () => cached };
}

const ok = (body: unknown): Reply => ({ status: 200, body });

/** The JSON of one part of a JWT. */
const partOf = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64url(part)));

describe("receipts: the Google access token", () => {
  // Catches an assertion that is malformed, signed wrongly or with the wrong claims: Google would
  // refuse it and every Android purchase would be unverified.
  it("posts a JWT that the account's public key verifies, with the scope, audience and a 3600 s life", async () => {
    const net = network([ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    await verifyGoogle("token-1", expected, account, seams());
    const [call] = net.tokenCalls();
    expect(call?.init.method).toBe("POST");
    expect(new Headers(call?.init.headers).get("content-type")).toBe(
      "application/x-www-form-urlencoded"
    );
    const form = new URLSearchParams(String(call?.init.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [head = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
    expect(partOf(head)).toEqual({ alg: "RS256", typ: "JWT" });
    const iat = Math.floor(start / 1000);
    expect(partOf(claims)).toEqual({
      iss: email,
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: tokenUrl,
      iat,
      exp: iat + 3600
    });
    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      fromBase64url(signature) ?? new Uint8Array(),
      new TextEncoder().encode(`${head}.${claims}`)
    );
    expect(verified).toBe(true);
  });

  // Catches a token fetched for every check (one RSA signature and one call more each time), and a
  // token kept past its life or dropped before it.
  it("is reused until 60 s before it expires and asked again from then, not one second earlier", async () => {
    const net = network(Array.from({ length: 4 }, () => ok(purchase("PURCHASED"))));
    const { seams, clock } = isolate(net.fetch);
    await verifyGoogle("token-1", expected, account, seams());
    const until = start + (3599 - 60) * 1000;
    clock.now = until - 1000;
    await verifyGoogle("token-2", expected, account, seams());
    expect(net.tokenCalls()).toHaveLength(1);
    clock.now = until;
    await verifyGoogle("token-3", expected, account, seams());
    expect(net.tokenCalls()).toHaveLength(2);
    const auth = net
      .purchaseCalls()
      .map(call => new Headers(call.init.headers).get("authorization"));
    expect(auth).toEqual(["Bearer ya29.t1", "Bearer ya29.t1", "Bearer ya29.t2"]);
  });

  // Catches a dead token that is kept: every check after a revoked token would fail for an hour.
  it("is dropped by a 401 of the API, and the next check asks for a new one", async () => {
    const net = network([{ status: 401 }, ok(purchase("PURCHASED"))]);
    const { seams, cached } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "unverified"
    });
    expect(net.purchaseCalls()).toHaveLength(1);
    expect(cached()).toBeUndefined();
    const again = await verifyGoogle("token-1", expected, account, seams());
    expect(again.verdict).toBe("valid");
    expect(net.tokenCalls()).toHaveLength(2);
  });

  // Catches a failed exchange answered as a verdict on the purchase, and one whose answer is cached.
  it.each([
    ["a token endpoint that is not 200", { status: 400, body: { error: "invalid_grant" } }],
    ["an answer with no access token", { status: 200, body: { expires_in: 3599 } }],
    ["an answer that is not JSON", { status: 200, text: "<html>" }]
  ])("is unverified with %s and caches nothing", async (_name, reply) => {
    const net = network([ok(purchase("PURCHASED"))], reply);
    const { seams, cached } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "unverified"
    });
    expect(net.purchaseCalls()).toHaveLength(0);
    expect(cached()).toBeUndefined();
  });

  // Catches a broken secret that reaches the network or brands the buyer as a cheater, and one
  // logged on every check instead of told once.
  it.each([
    ["a secret that is not JSON", "{not json"],
    ["a secret without private_key", JSON.stringify({ client_email: email })],
    [
      "a secret without client_email",
      JSON.stringify({ private_key: "-----BEGIN PRIVATE KEY-----" })
    ],
    [
      "a key that does not import",
      JSON.stringify({
        client_email: email,
        private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----"
      })
    ]
  ])("is unverified with no call for %s", async (_name, secret) => {
    const net = network([ok(purchase("PURCHASED"))]);
    const { seams, warn } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, secret, seams())).toEqual({
      verdict: "unverified"
    });
    expect(net.calls).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith("analytics:bad-google-account");
  });
});

describe("receipts: the Google purchase", () => {
  // Catches a cancelled or pending purchase counted as bought, a purchase id other than the token,
  // a date read from elsewhere, and a product that is not compared.
  it.each([
    ["PURCHASED of the product", purchase("PURCHASED"), "valid"],
    [
      "PURCHASED with two line items, one of them ours",
      purchase("PURCHASED", ["pack.big", "pack.small"]),
      "valid"
    ],
    ["PURCHASED of another product", purchase("PURCHASED", ["pack.big"]), "invalid"],
    [
      "PURCHASED with no line items",
      { ...purchase("PURCHASED"), productLineItem: undefined },
      "invalid"
    ],
    ["CANCELLED", purchase("CANCELLED"), "invalid"],
    ["PENDING", purchase("PENDING"), "unverified"],
    ["a state Google may add", purchase("PURCHASE_STATE_UNSPECIFIED"), "unverified"],
    ["no state", { productLineItem: [{ productId: "pack.small" }] }, "unverified"],
    [
      "a completion time that is not a date",
      purchase("PURCHASED", ["pack.small"], "yesterday"),
      "unverified"
    ]
  ])("a 200 with %s gives its verdict", async (_name, body, verdict) => {
    const net = network([ok(body)]);
    const { seams } = isolate(net.fetch);
    const answer = await verifyGoogle("token-1", expected, account, seams());
    expect(answer.verdict).toBe(verdict);
    if (verdict === "valid") {
      expect(answer).toEqual({
        verdict: "valid",
        purchase: "token-1",
        purchasedAt: Date.parse(completion)
      });
    }
  });

  // Catches a body that cannot be read taken as a forgery.
  it("a 200 whose body is not JSON is unverified", async () => {
    const net = network([{ status: 200, text: "<html>" }]);
    const { seams } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "unverified"
    });
  });

  // Catches a debug app that is never asked, and a forged token that is unverified for ever
  // instead of invalid, or that asks more than the apps of the project.
  it.each([
    404, 422
  ])("a %s from the first app and a 200 from the second is valid", async status => {
    const net = network([{ status }, ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    const answer = await verifyGoogle("token-1", expected, account, seams());
    expect(answer.verdict).toBe("valid");
    expect(net.purchaseCalls().map(call => call.url)).toEqual([
      `${publisher}/${release}/purchases/productsv2/tokens/token-1`,
      `${publisher}/${debug}/purchases/productsv2/tokens/token-1`
    ]);
  });

  it.each([
    400, 404, 410
  ])("a %s from every app is invalid and stops after the last app", async status => {
    const net = network([{ status }, { status }, ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "invalid"
    });
    expect(net.purchaseCalls()).toHaveLength(2);
  });

  // Catches an outage that brands honest buyers as cheaters, and a loop that asks the next app
  // after the API said it is busy or forbidden.
  it.each([
    403, 429, 500, 503
  ])("a %s from the first app is unverified after one call", async status => {
    const net = network([{ status }, ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "unverified"
    });
    expect(net.purchaseCalls()).toHaveLength(1);
  });

  it("a fetch that throws is unverified", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url === tokenUrl) return Response.json({ access_token: "ya29.t1", expires_in: 3599 });
      throw new TypeError("network down");
    });
    const { seams } = isolate(fetch);
    expect(await verifyGoogle("token-1", expected, account, seams())).toEqual({
      verdict: "unverified"
    });
  });

  // Catches a token with `/` or `?` that asks another resource, and a product put in the path of
  // the v2 method, which has none.
  it("encodes the app and the token in the path and puts no product in it", async () => {
    const net = network([ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    const answer = await verifyGoogle(
      "a/b?c#d",
      { apps: ["app.one"], product: "pack.small" },
      account,
      seams()
    );
    expect(answer.verdict).toBe("valid");
    const [call] = net.purchaseCalls();
    expect(call?.url).toBe(`${publisher}/app.one/purchases/productsv2/tokens/a%2Fb%3Fc%23d`);
    expect(call?.url).not.toContain("pack.small");
    expect(call?.init.method ?? "GET").toBe("GET");
  });

  // Catches a project with no apps whose every forged token is `invalid` by an empty loop.
  it("a project with no apps is unverified with no call", async () => {
    const net = network([]);
    const { seams } = isolate(net.fetch);
    expect(
      await verifyGoogle("token-1", { apps: [], product: "pack.small" }, account, seams())
    ).toEqual({
      verdict: "unverified"
    });
    expect(net.calls).toHaveLength(0);
  });
});

describe("receipts: the Google deadline", () => {
  // Catches work that runs on after the game's wait: a check past its deadline asks nothing.
  it("a check whose deadline has passed makes no call and is unverified", async () => {
    const net = network([ok(purchase("PURCHASED"))]);
    const { seams } = isolate(net.fetch);
    expect(await verifyGoogle("token-1", expected, account, seams(start))).toEqual({
      verdict: "unverified"
    });
    expect(net.calls).toHaveLength(0);
  });

  // Catches a call without the abort: a store that never answers would hold the isolate.
  it("a fetch that never answers ends by the abort as unverified", async () => {
    const hung = vi.fn(async (url: string, init: RequestInit) => {
      if (url === tokenUrl) return Response.json({ access_token: "ya29.t1", expires_in: 3599 });
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    });
    const { seams } = isolate(hung);
    const begun = performance.now();
    expect(await verifyGoogle("token-1", expected, account, seams(start + 40))).toEqual({
      verdict: "unverified"
    });
    expect(performance.now() - begun).toBeLessThan(2000);
    expect(hung).toHaveBeenCalledTimes(2);
  });
});

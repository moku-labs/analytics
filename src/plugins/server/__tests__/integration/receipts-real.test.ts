// The plugin with its real store calls (no fakes): the wiring of `createVerifiers` to the endpoint.
import { describe, expect, it } from "vitest";
import { sign } from "../../../../protocol";
import { at, bench, project, projectKey, rows } from "./harness";

/** One signed receipt request. */
function receiptRequest(body: unknown): Request {
  const text = JSON.stringify(body);
  return new Request(`https://analytics.test/v1/receipt/${project}?sig=${sign(projectKey, text)}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8" },
    body: text
  });
}

describe("receipts with the real store calls", () => {
  // Catches the two store calls wired to each other's store, and a real call that throws into the
  // endpoint: a proof that is no transaction is `invalid` (counted), a Google proof is `unverified`
  // (the secret has no `private_key`, so no token is made and nothing is asked), both answered
  // with `200`.
  it("receipts: a proof that is not a transaction is invalid and a Google proof is unverified", async () => {
    const account = '{"client_email":"analytics@example.test"}';
    const test = await bench({ secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account } });
    at("2026-12-05T10:00:00Z");
    const ask = async (store: string) => {
      const response = await test.app.analytics.receipts.check(
        test.env,
        receiptRequest({ store, product: "pack.small", proof: "not-a-transaction" })
      );
      const body: unknown = await response.json();
      return { status: response.status, body };
    };
    expect(await ask("apple")).toEqual({ status: 200, body: { verdict: "invalid" } });
    expect(await ask("google")).toEqual({ status: 200, body: { verdict: "unverified" } });
    expect(await rows(test.game, "SELECT name, value FROM counters ORDER BY name")).toEqual([
      { name: "receipts.invalid", value: 1 },
      { name: "receipts.unverified", value: 1 }
    ]);
  });
});

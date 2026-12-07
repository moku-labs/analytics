import { describe, expect, it } from "vitest";
import { fromBase64url, utf8 } from "../../../../protocol";
import { at, bench, packet, playerA, project, send, timeKeys } from "./harness";

async function verifies(publicKey: CryptoKey, text: string, sig: string): Promise<boolean> {
  const signature = fromBase64url(sig) ?? new Uint8Array(0);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, utf8(text));
}

describe("time", () => {
  it("the signature verifies with the public key and the packet id as nonce", async () => {
    const keys = await timeKeys();
    const test = await bench({ keys });
    at("2026-12-05T10:00:00Z");
    const answer = await send(test, packet("p-7f3a", playerA));
    const time = answer.body.time as { now: number; nonce: string; sig: string };
    expect(time.nonce).toBe("p-7f3a");
    expect(time.now).toBe(Date.UTC(2026, 11, 5, 10));
    expect(fromBase64url(time.sig)?.length).toBe(64);
    expect(await verifies(keys.publicKey, `${project}.p-7f3a.${time.now}`, time.sig)).toBe(true);
    expect(await verifies(keys.publicKey, `${project}.p-7f3b.${time.now}`, time.sig)).toBe(false);
    expect(await verifies(keys.publicKey, `xx7k2.p-7f3a.${time.now}`, time.sig)).toBe(false);
    expect(await verifies(keys.publicKey, `${project}.p-7f3a.${time.now + 1}`, time.sig)).toBe(
      false
    );
  });

  it("answer: 200 signed, 400 for a bad nonce, 404 for an unknown project, 429 over the limit", async () => {
    const keys = await timeKeys();
    let allowed = true;
    const test = await bench({ keys, allow: () => allowed });
    at("2026-12-05T10:00:00Z");
    const ask = async (path: string) => {
      const response = await test.app.analytics.time.answer(
        test.env,
        new Request(`https://analytics.test${path}`)
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const ok = await ask(`/v1/time/${project}?nonce=n-1`);
    expect(ok.status).toBe(200);
    const sig = String(ok.body.sig);
    expect(await verifies(keys.publicKey, `${project}.n-1.${String(ok.body.now)}`, sig)).toBe(true);
    const statusOf = async (path: string) => {
      const answer = await ask(path);
      return answer.status;
    };
    expect(await statusOf(`/v1/time/${project}`)).toBe(400);
    expect(await statusOf(`/v1/time/${project}?nonce=${"a".repeat(65)}`)).toBe(400);
    expect(await statusOf(`/v1/time/${project}?nonce=a.b`)).toBe(400);
    expect(await statusOf("/v1/time/nope?nonce=n-1")).toBe(404);
    allowed = false;
    expect(await statusOf(`/v1/time/${project}?nonce=n-1`)).toBe(429);
    expect(test.tally.written).toBe(0);
  });

  it("without the secret the time endpoint is 503 and the ingest answer has no time", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const response = await test.app.analytics.time.answer(
      test.env,
      new Request(`https://analytics.test/v1/time/${project}?nonce=n-1`)
    );
    expect(response.status).toBe(503);
    const answer = await send(test, packet("p-1", playerA));
    expect(answer.body.status).toBe("accepted");
    expect(answer.body).not.toHaveProperty("time");
    const warnings = test.app.log.trace().filter(entry => entry.level === "warn");
    expect(warnings).toHaveLength(1);
  });
});

import { describe, expect, it } from "vitest";
import { at, bench, ingestRequest, packet, playerA, project, rows } from "./harness";

describe("endpoints", () => {
  it("gameEndpoints route ingest and time; scheduledEndpoints run the daily retention", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const ingest = await test.app.server.handle(
      ingestRequest(packet("p-1", playerA)),
      test.env,
      test.exec
    );
    expect(await ingest.json()).toMatchObject({ status: "accepted" });
    const time = await test.app.server.handle(
      new Request(`https://analytics.test/v1/time/${project}?nonce=n-1`),
      test.env,
      test.exec
    );
    expect(time.status).toBe(503);
    expect(time.headers.get("access-control-allow-origin")).toBe("*");
    const controller = { cron: "23 3 * * *", scheduledTime: Date.now(), noRetry: () => {} };
    await test.app.server.scheduled(controller, test.env, test.exec);
    expect(await rows(test.game, "SELECT kind FROM runs")).toEqual([{ kind: "retention" }]);
  });

  it("an app whose plugin has no shared database answers 503 not-configured", async () => {
    const test = await bench();
    const unconfigured = test.newApp("");
    const response = await unconfigured.analytics.ingest.accept(
      test.env,
      test.exec,
      ingestRequest(packet("p-1", playerA))
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "not-configured" });
  });
});

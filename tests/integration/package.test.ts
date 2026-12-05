/**
 * @file The cross-unit test of build stage 3: a headless game with the game plugin sends real
 * packets, signed with the project key, through its fetch seam into the ingest endpoint of the
 * server plugin over a real local D1 (miniflare). No network and no real clock: the plugin's
 * `now` and `ticks` seams and the server's `Date` are fixed.
 */
import { createHeadless } from "@moku-labs/game/testing";
import { describe, expect, it } from "vitest";
import { testGame } from "../../src/plugins/game/__tests__/fixtures/game";
import { fakeSeams, schema as gameSchema } from "../../src/plugins/game/__tests__/fixtures/scope";
import {
  at,
  bench,
  project,
  projectKey,
  rows
} from "../../src/plugins/server/__tests__/integration/harness";
import { schemaData } from "../../src/protocol";

/** One request the game sent, and what the server answered. */
type Exchange = {
  url: string;
  sent: string;
  status: number;
  body: Record<string, unknown>;
};

/**
 * Waits real macrotasks until `idle` has held for ten turns in a row; the local D1 answers
 * through real I/O, and the queue of the plugin sends one packet after another.
 */
async function settle(idle: () => boolean): Promise<void> {
  let quiet = 0;
  for (let turn = 0; turn < 600 && quiet < 10; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    quiet = idle() ? quiet + 1 : 0;
  }
}

describe("package: game plugin and server plugin", () => {
  it("a headless game sends real packets to the local server of stage 2 and each is accepted", async () => {
    at("2026-12-05T12:00:00.000Z");
    const server = await bench();
    // The project of the bench knows the schema of the game under the same version.
    await server.shared
      .prepare("UPDATE schemas SET data = ? WHERE project = ?")
      .bind(JSON.stringify(schemaData(gameSchema)), project)
      .run();

    // The game: the fixture game with the plugin, its fetch seam routed into the ingest endpoint.
    const fake = fakeSeams();
    const exchanges: Exchange[] = [];
    let inFlight = 0;
    fake.seams.fetch = async (url, init) => {
      inFlight += 1;
      try {
        const request = new Request(url, {
          method: init.method,
          headers: { "content-type": "text/plain;charset=UTF-8" },
          body: init.body ?? ""
        });
        const response = await server.app.analytics.ingest.accept(server.env, server.exec, request);
        const text = await response.text();
        exchanges.push({
          url,
          sent: init.body ?? "",
          status: response.status,
          body: JSON.parse(text) as Record<string, unknown>
        });
        return { status: response.status, text: () => Promise.resolve(text) };
      } finally {
        inFlight -= 1;
      }
    };
    const { app } = testGame({
      project,
      endpoint: "https://analytics.test",
      key: projectKey,
      version: "1.0.3",
      build: 31,
      schema: gameSchema,
      transport: { dev: "send" },
      seams: fake.seams
    }).headless();
    const run = await createHeadless(app);
    const player = app.analytics.status().player;
    expect(player).toMatch(/^[\w-]{22}$/);

    // A short flow: a spend, a tutorial step, a crashed node, then background and back.
    await run.walk([
      { at: "home", intent: "buy" },
      { at: "home", intent: "learn" },
      { at: "home", intent: "crash" }
    ]);
    app.lifecycle.push("background");
    await settle(() => inFlight === 0);
    fake.clock.ticks += 5000;
    app.lifecycle.pop("background");
    await run.stop();
    await settle(() => inFlight === 0 && app.analytics.status().queued === 0);

    const sent = exchanges.map(exchange => JSON.parse(exchange.sent) as { packet: string });
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(exchanges.map(exchange => exchange.status)).toEqual(sent.map(() => 200));
    expect(exchanges.map(exchange => exchange.body.status)).toEqual(sent.map(() => "accepted"));
    expect(
      exchanges.every(exchange =>
        exchange.url.startsWith(`https://analytics.test/v1/ingest/${project}?sig=`)
      )
    ).toBe(true);
    expect(app.analytics.status().queued).toBe(0);

    // Every packet is a row of `packets`, under the player id the game holds.
    const stored = await rows<{ packet: string; player: string; session: string; records: number }>(
      server.game,
      "SELECT packet, player, session, records FROM packets ORDER BY id"
    );
    expect(stored.map(row => row.packet).toSorted()).toEqual(
      sent.map(item => item.packet).toSorted()
    );
    expect(new Set(stored.map(row => row.player))).toEqual(new Set([player]));
    expect(stored.reduce((total, row) => total + row.records, 0)).toBeGreaterThanOrEqual(6);

    const players = await rows<{ player: string; first_day: string; platform: string }>(
      server.game,
      "SELECT player, first_day, platform FROM players"
    );
    expect(players).toEqual([{ player, first_day: "2026-12-05", platform: "android" }]);
    const days = await rows<{ day: string; player: string }>(
      server.game,
      "SELECT day, player FROM player_days"
    );
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day: "2026-12-05", player });

    // The server's answer carries the day and the control the game stores.
    expect(exchanges[0]?.body).toMatchObject({ day: "2026-12-05", control: { collect: true } });
  });
});

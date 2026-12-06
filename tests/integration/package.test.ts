/**
 * @file The cross-unit tests of the package: a headless game with the game plugin sends real
 * packets, signed with the project key, through its fetch seam into the ingest endpoint of the
 * server plugin over a real local D1 (miniflare), and verifies the server's signed time with a real
 * ECDSA key. No network and no real clock: the plugin's `now` and `ticks` seams and the server's
 * `Date` are fixed.
 */
import { createHeadless } from "@moku-labs/game/testing";
import { describe, expect, it } from "vitest";
import { type Heard, testGame } from "../../src/plugins/game/__tests__/fixtures/game";
import {
  type Fake,
  fakeSeams,
  schema as gameSchema
} from "../../src/plugins/game/__tests__/fixtures/scope";
import { realSeams } from "../../src/plugins/game/seams";
import {
  heldOf,
  nothing,
  withError
} from "../../src/plugins/server/__tests__/integration/forget-kit";
import {
  at,
  type Bench,
  bench,
  packet,
  project,
  projectKey,
  record,
  rows,
  send,
  timeKeys
} from "../../src/plugins/server/__tests__/integration/harness";
import { base64url, type SignedTime, schemaData } from "../../src/protocol";

/** One request the game sent, and what the server answered. */
type Exchange = {
  url: string;
  sent: string;
  status: number;
  body: Record<string, unknown>;
};

/** What a test may change in a signed time before the game sees it. */
type Rewrite = (kind: "time" | "ingest", time: SignedTime) => SignedTime;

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

/**
 * Registers the schema of the game under the version the bench's project knows.
 *
 * @param server - The bench.
 */
async function knowSchema(server: Bench): Promise<void> {
  await server.shared
    .prepare("UPDATE schemas SET data = ? WHERE project = ?")
    .bind(JSON.stringify(schemaData(gameSchema)), project)
    .run();
}

/**
 * Routes the game's fetch seam into the server plugin: a request to the ingest URL goes to the
 * ingest endpoint, one to the time URL to the time endpoint.
 *
 * @param server - The bench.
 * @param fake - The seams of the game.
 * @param rewrite - A change to the signed time of an answer, to play a forger.
 * @returns The exchanges of each endpoint and whether a request is still out.
 */
function connect(server: Bench, fake: Fake, rewrite?: Rewrite) {
  const ingest: Exchange[] = [];
  const times: Exchange[] = [];
  const forgets: Exchange[] = [];
  let inFlight = 0;
  const answer = (url: string, init: { method: string; body?: string }) => {
    if (url.includes("/v1/time/"))
      return server.app.analytics.time.answer(server.env, new Request(url));
    const request = new Request(url, {
      method: init.method,
      headers: { "content-type": "text/plain;charset=UTF-8" },
      body: init.body ?? ""
    });
    return url.includes("/v1/forget/")
      ? server.app.analytics.forget.accept(server.env, server.exec, request)
      : server.app.analytics.ingest.accept(server.env, server.exec, request);
  };
  const forged = (isTime: boolean, body: Record<string, unknown>): Record<string, unknown> => {
    const time = (isTime ? body : body.time) as SignedTime | undefined;
    if (!rewrite || !time) return body;
    const changed = rewrite(isTime ? "time" : "ingest", time);
    return isTime ? { ...changed } : { ...body, time: changed };
  };
  fake.seams.fetch = async (url, init) => {
    inFlight += 1;
    try {
      const isTime = url.includes("/v1/time/");
      const response = await answer(url, init);
      const parsed = (await response.json()) as Record<string, unknown>;
      const body = response.status === 200 ? forged(isTime, parsed) : parsed;
      const kept = isTime ? times : url.includes("/v1/forget/") ? forgets : ingest;
      kept.push({ url, sent: init.body ?? "", status: response.status, body });
      return { status: response.status, text: () => Promise.resolve(JSON.stringify(body)) };
    } finally {
      inFlight -= 1;
    }
  };
  return { ingest, times, forgets, busy: () => inFlight > 0 };
}

describe("package: game plugin and server plugin", () => {
  it("a headless game sends real packets to the local server of stage 2 and each is accepted", async () => {
    at("2026-12-05T12:00:00.000Z");
    const server = await bench();
    // The project of the bench knows the schema of the game under the same version.
    await knowSchema(server);

    // The game: the fixture game with the plugin, its fetch seam routed into the ingest endpoint.
    const fake = fakeSeams();
    const net = connect(server, fake);
    const exchanges = net.ingest;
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
    await settle(() => !net.busy());
    fake.clock.ticks += 5000;
    app.lifecycle.pop("background");
    await run.stop();
    await settle(() => !net.busy() && app.analytics.status().queued === 0);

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

  it("the game verifies the server's signed time end to end", async () => {
    at("2026-12-05T12:00:00.000Z");
    const keys = await timeKeys();
    const server = await bench({ keys });
    await knowSchema(server);
    const opened = Date.UTC(2026, 11, 5, 12);
    const publicKey = base64url(
      new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer)
    );

    // The real signature check of the plugin, with the public half of the server's key.
    const fake = fakeSeams();
    fake.seams.verify = realSeams.verify;
    const net = connect(server, fake);
    const heard: Heard = [];
    const { app } = testGame(
      {
        project,
        endpoint: "https://analytics.test",
        key: projectKey,
        timeKey: publicKey,
        version: "1.0.3",
        build: 31,
        schema: gameSchema,
        transport: { dev: "send" },
        seams: fake.seams
      },
      heard
    ).headless();
    const run = await createHeadless(app);
    expect(app.analytics.status().clock).toBe("device");

    // The first rest, with no packet to send: the plugin asks the time endpoint and checks the answer.
    await run.walk([{ at: "home", intent: "learn" }]);
    await settle(() => !net.busy());
    expect(net.times).toHaveLength(1);
    expect(net.times[0]?.status).toBe(200);
    const nonce = new URL(net.times[0]?.url ?? "").searchParams.get("nonce");
    expect(net.times[0]?.body).toMatchObject({ now: opened, nonce });
    expect(app.analytics.status().clock).toBe("server");
    expect(heard).toEqual([{ name: "analytics:time", payload: { now: opened, source: "server" } }]);

    // Thirty seconds later a background sends a packet: its answer carries the time, signed with
    // the packet id as nonce, and the game takes that sample too.
    at("2026-12-05T12:00:30.000Z");
    fake.clock.ticks += 30_000;
    app.lifecycle.push("background");
    await settle(() => !net.busy() && app.analytics.status().queued === 0);
    const packet = (JSON.parse(net.ingest[0]?.sent ?? "{}") as { packet: string }).packet;
    expect(net.ingest[0]?.body.time).toMatchObject({ nonce: packet, now: opened + 30_000 });
    expect(heard.map(event => event.payload)).toEqual([
      { now: opened, source: "server" },
      { now: opened + 30_000, source: "counter" },
      { now: opened + 30_000, source: "server" }
    ]);
    expect(app.analytics.status().clock).toBe("server");
    app.lifecycle.pop("background");
    await run.stop();
  });

  it("a forged or replayed time from the server's own endpoints is no sample", async () => {
    at("2026-12-05T12:00:00.000Z");
    const keys = await timeKeys();
    const server = await bench({ keys });
    await knowSchema(server);
    const publicKey = base64url(
      new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer)
    );

    // The time endpoint's signature is damaged; the ingest answer's time carries another nonce.
    const fake = fakeSeams();
    fake.seams.verify = realSeams.verify;
    const net = connect(server, fake, (kind, time) =>
      kind === "time"
        ? { ...time, sig: `${time.sig.startsWith("A") ? "B" : "A"}${time.sig.slice(1)}` }
        : { ...time, nonce: "p-replayed" }
    );
    const heard: Heard = [];
    const { app } = testGame(
      {
        project,
        endpoint: "https://analytics.test",
        key: projectKey,
        timeKey: publicKey,
        version: "1.0.3",
        build: 31,
        schema: gameSchema,
        transport: { dev: "send" },
        seams: fake.seams
      },
      heard
    ).headless();
    const run = await createHeadless(app);
    await run.walk([{ at: "home", intent: "learn" }]);
    await settle(() => !net.busy());
    app.lifecycle.push("background");
    await settle(() => !net.busy() && app.analytics.status().queued === 0);

    expect(net.times).toHaveLength(1);
    expect(net.ingest.length).toBeGreaterThanOrEqual(1);
    expect(heard).toEqual([]);
    expect(app.analytics.status().clock).toBe("device");
    app.lifecycle.pop("background");
    await run.stop();
  });

  // Catches a request the game builds in a way the server does not take (the url, the signature or
  // the body), a sweep that leaves a table holding the old id, and a new session that goes on
  // under the old id: each unit is green alone, only the two together show it.
  it("a headless game forgets its player end to end", async () => {
    at("2026-12-05T12:00:00.000Z");
    const server = await bench();
    await knowSchema(server);
    const fake = fakeSeams();
    const net = connect(server, fake);
    const heard: Heard = [];
    const { app } = testGame(
      {
        project,
        endpoint: "https://analytics.test",
        key: projectKey,
        version: "1.0.3",
        build: 31,
        schema: gameSchema,
        transport: { dev: "send" },
        seams: fake.seams
      },
      heard
    ).headless();
    const run = await createHeadless(app);
    const old = app.analytics.status().player ?? "";
    expect(old).toMatch(/^[\w-]{22}$/);

    // The old id has real packets, and rows in every table a deletion must reach.
    await run.walk([
      { at: "home", intent: "buy" },
      { at: "home", intent: "learn" }
    ]);
    app.lifecycle.push("background");
    await settle(() => !net.busy() && app.analytics.status().queued === 0);
    app.lifecycle.pop("background");
    await send(server, withError("p-old-error", old));
    await send(server, packet("p-old-quarantine", old, { records: [record("forget.unknown")] }));
    const before = await heldOf(server.game, old);
    expect(net.ingest.length).toBeGreaterThanOrEqual(1);
    expect(before.packets).toBeGreaterThanOrEqual(2);
    expect(before).toMatchObject({ quarantine: 1, pairs: 1, players: 1, forget: 0 });
    expect(before.days).toBeGreaterThanOrEqual(1);

    // The game asks; its request reaches the endpoint of the server and is taken.
    app.analytics.forget();
    const fresh = app.analytics.status().player;
    expect(fresh).toMatch(/^[\w-]{22}$/);
    expect(fresh).not.toBe(old);
    await run.walk([{ at: "home", intent: "learn" }]);
    await settle(() => !net.busy());
    expect(net.forgets).toHaveLength(1);
    const [exchange] = net.forgets;
    expect(exchange?.url.startsWith(`https://analytics.test/v1/forget/${project}?sig=`)).toBe(true);
    expect(JSON.parse(exchange?.sent ?? "{}")).toEqual({ v: 1, player: old });
    expect(exchange).toMatchObject({ status: 200, body: { taken: true } });
    expect(heard).toEqual([{ name: "analytics:forgotten", payload: { taken: true } }]);
    expect(app.analytics.status().player).toBe(fresh);

    // The server's runs remove every row of the old id.
    for (let turn = 0; turn < 12; turn += 1) {
      await server.app.analytics.forget.run(server.env);
      const held = await heldOf(server.game, old);
      if (held.forget === 0) break;
    }
    expect(await heldOf(server.game, old)).toEqual(nothing);

    // A later packet arrives under the new id, and nothing of the old one is made again.
    app.lifecycle.push("background");
    await settle(() => !net.busy() && app.analytics.status().queued === 0);
    const owners = await rows<{ player: string }>(
      server.game,
      "SELECT DISTINCT player FROM packets WHERE player <> ''"
    );
    expect(owners).toEqual([{ player: app.analytics.status().player }]);
    expect(await heldOf(server.game, old)).toEqual(nothing);
    app.lifecycle.pop("background");
    await run.stop();
  });
});

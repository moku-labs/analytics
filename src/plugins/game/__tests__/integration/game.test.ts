import { createApp } from "@moku-labs/game";
import { createHeadless } from "@moku-labs/game/testing";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { ChaosKind } from "../../../../game";
import { chaos } from "../../../../game";
import { checkPacket, defaultSwitches } from "../../../../protocol";
import { trackOf } from "../../effect";
import { analyticsPlugin } from "../../index";
import type { Api, Config } from "../../types";
import { type Heard, testGame } from "../fixtures/game";
import {
  accepted,
  drain,
  type Fake,
  fakeSeams,
  noon,
  schema,
  sentPackets,
  signedReply,
  signing
} from "../fixtures/scope";

/**
 * Builds a game app of the engine with the plugin. Typed here, called only by the runtime test.
 */
const makeApp = () => createApp({ plugins: [analyticsPlugin] });

/**
 * The plugin config of a test over the fake seams.
 *
 * @param fake - The seams.
 * @param patch - Config members to change.
 * @returns The config.
 */
const analyticsOf = (fake: Fake, patch: Partial<Config> = {}): Partial<Config> => ({
  project: "mm",
  endpoint: "https://analytics.test",
  key: "k3y",
  version: "1.0.3",
  build: 31,
  schema,
  transport: { dev: "send" },
  seams: fake.seams,
  ...patch
});

/**
 * Starts the fixture game headless with the plugin.
 *
 * @param analytics - The plugin config.
 * @returns The app and the running game.
 */
const play = async (analytics: Partial<Config> | undefined) => {
  const { app } = testGame(analytics).headless();
  const run = await createHeadless(app);
  return { app, run };
};

const isOk = (packet: unknown) => checkPacket(packet, schema, defaultSwitches).verdict;

const namesOf = (packets: Record<string, unknown>[]) =>
  packets.flatMap(packet => (packet.records as { name: string }[]).map(record => record.name));

describe("game plugin in an app of the engine", () => {
  it("is accepted by createApp and lands on app.analytics with the plugin's Api", () => {
    expectTypeOf<ReturnType<typeof makeApp>["analytics"]>().toEqualTypeOf<Api>();
  });

  // Hard rule 1 holds in every build state: no method of the skeleton throws.
  it("lets every method of app.analytics be called without a throw", () => {
    const app = makeApp();

    expect(() => {
      app.analytics.track({ name: "album.packOpened", fields: { fresh: true } });
      app.analytics.flush();
      app.analytics.receipts.check({
        store: "apple",
        product: "crystals.small",
        purchase: "2000000123",
        proof: "proof"
      });
    }).not.toThrow();
    const status = app.analytics.status();
    expect(status).toMatchObject({ collecting: false, fuse: false, queued: 0, dropped: 0 });
    expect(status.player).toBeNull();
    expect(app.analytics.support.mailto()).toBe("");
  });

  // Bug: the full path from the game to the wire produces a packet the server refuses.
  it("a full headless session sends packets that checkPacket accepts with verdict ok", async () => {
    const fake = fakeSeams();
    const { app, run } = await play(analyticsOf(fake));
    await run.walk([
      { at: "home", intent: "buy" },
      { at: "home", intent: "learn" },
      { at: "home", intent: "crash" }
    ]);
    // The kernel runs hooks after the emitter's turn: each change is let through before the next.
    app.lifecycle.push("background");
    await drain();
    fake.clock.ticks += 5000;
    app.lifecycle.pop("background");
    await drain();
    await run.stop();
    await drain();

    const packets = sentPackets(fake);
    expect(packets.length).toBeGreaterThanOrEqual(2);
    expect(packets.map(packet => isOk(packet))).toEqual(packets.map(() => "ok"));
    const names = namesOf(packets);
    for (const name of [
      "session.start",
      "economy.spend",
      "progress.complete",
      "error.flow",
      "session.background",
      "session.resume",
      "session.end"
    ]) {
      expect(names).toContain(name);
    }
    const spend = packets
      .flatMap(packet => packet.records as { name: string; a: object }[])
      .find(record => record.name === "economy.spend");
    expect(spend?.a).toEqual({ currency: "crystals", sum: 25, balance: 75, where: "shop.deal" });
  });

  // Bug: a fault of the plugin's world (network, storage, clock) reaches the game.
  it.each<ChaosKind>([
    "throws",
    "stalls",
    "full",
    "jumps"
  ])("chaos: a headless game plays to the end under throws, stalls, full and jumps with no throw and no awaited call (%s)", async kind => {
    const route = [
      { at: "home", intent: "buy" },
      { at: "home", intent: "open" },
      { at: "home", intent: "crash" },
      { at: "home", intent: "toggle" },
      { at: "home", intent: "toggle" }
    ];
    const plain = await play(undefined);
    await plain.run.walk(route);
    const expected = plain.app.model.store.snapshot().player;
    await plain.run.stop();

    const { app, run } = await play({ ...analyticsOf(fakeSeams()), seams: chaos(kind) });
    await run.walk(route);
    const answers = [
      app.analytics.track({ name: "album.packOpened", fields: { fresh: true } }),
      app.analytics.flush(),
      app.analytics.receipts.check({ store: "apple", product: "p", purchase: "1", proof: "x" })
    ];
    app.lifecycle.push("background");
    app.lifecycle.pop("background");
    expect(() => app.analytics.support.mailto()).not.toThrow();
    const status = app.analytics.status();

    expect(answers).toEqual([undefined, undefined, undefined]);
    expect(app.model.store.snapshot().player).toEqual(expected);
    expect(status.fuse).toBe(kind === "throws");
    await expect(run.stop()).resolves.toBeUndefined();
  });

  // Bug: the first screen waits for the network, or a queued packet goes out during boot.
  it("nothing is sent and no fetch is called before the first flow:rest", async () => {
    const fake = fakeSeams();
    fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: "{}" }]));
    const { app } = testGame(analyticsOf(fake)).headless();
    app.analytics.flush();
    await drain();
    expect(fake.requests).toHaveLength(0);

    // The engine emits no flow:rest for the start node of run(): the game sits on its first
    // screen and the network stays closed until the first edge into a rest node.
    const run = await createHeadless(app);
    app.analytics.flush();
    await drain();
    expect(fake.requests).toHaveLength(0);

    await run.walk([{ at: "home", intent: "learn" }]);
    await drain();
    expect(fake.requests.map(request => request.body)[0]).toBe("{}");
    expect(fake.requests).toHaveLength(2);
    await run.stop();
  });

  // Bug: a restore or a replay records history a second time, or typos compile.
  it("effect: trackOf types a name and its fields, and a fast walk records nothing", async () => {
    const track = trackOf(schema);
    // @ts-expect-error an event the schema does not declare
    track("album.unknown", { fresh: true });
    // @ts-expect-error a value outside the field's list
    track("album.packOpened", { rarity: "legendary", fresh: true });
    // @ts-expect-error a step the track does not have
    track.progress("tutorial", "fly", "complete");
    expectTypeOf(makeApp().analytics.track).returns.toEqualTypeOf<void>();

    const fake = fakeSeams();
    const { app, run } = await play(analyticsOf(fake));
    await run.walk([{ at: "home", intent: "open" }]);
    app.analytics.flush();
    await drain();
    expect(namesOf(sentPackets(fake))).not.toContain("game.album.packOpened");

    app.flow.setMode("live");
    run.answer({ intent: "open" });
    await drain();
    app.analytics.flush();
    await drain();
    expect(namesOf(sentPackets(fake))).toContain("game.album.packOpened");
    await run.stop();
  });

  // Bug: opting out still sends, or opting back in makes a new player.
  it("consent: off sends nothing and empties the queue; on again sends the same player id", async () => {
    const fake = fakeSeams();
    // Every send fails, so each packet stays in the queue where the test reads it.
    fake.reply = () => ({ status: 503, text: "" });
    const { app, run } = await play(analyticsOf(fake));
    const player = app.analytics.status().player;
    expect(player).toMatch(/^[\w-]{22}$/);
    app.analytics.flush();
    await drain();
    expect(app.analytics.status().queued).toBe(1);

    await run.walk([{ at: "home", intent: "toggle" }]);
    expect(app.analytics.status()).toMatchObject({ collecting: false, queued: 0 });
    expect(app.analytics.status().player).toBeNull();
    expect(fake.stored.get("queue")).toBe("[]");
    const sentBefore = fake.requests.length;
    app.analytics.track({ name: "album.packOpened", fields: { fresh: true } });
    app.analytics.flush();
    await drain();
    expect(fake.requests).toHaveLength(sentBefore);
    expect(app.analytics.status().queued).toBe(0);

    await run.walk([{ at: "home", intent: "toggle" }]);
    app.analytics.track({ name: "album.packOpened", fields: { fresh: true } });
    app.analytics.flush();
    const queue = JSON.parse(fake.stored.get("queue") ?? "[]") as { body: string }[];
    const packet = JSON.parse(queue.at(-1)?.body ?? "{}") as { player: { id: string } };
    expect(packet.player.id).toBe(player);
    expect(app.analytics.status().player).toBe(player);
    await run.stop();
  });

  // Bug: a player who never switched analytics on gets an id, or status shows a stale one.
  it("status: player is null with consent off and the id with it on", async () => {
    const off = fakeSeams();
    const { app: offApp, run: offRun } = await play(analyticsOf(off));
    await offRun.walk([{ at: "home", intent: "toggle" }]);
    expect(offApp.analytics.status().player).toBeNull();
    await offRun.stop();

    const on = fakeSeams();
    const { app, run } = await play(analyticsOf(on));
    expect(app.analytics.status().player).toBe(JSON.parse(on.stored.get("player") ?? "").id);
    await run.stop();
  });

  // Bug: the hooks are not wired: the first rest never asks for the time, a background never moves
  // the source, or a check never answers in a real app.
  it("clock and receipts in an app: the first rest asks the time, a background moves the source, a check answers by event", async () => {
    const fake = fakeSeams();
    signing(fake);
    fake.reply = request => {
      if (request.url.includes("/v1/receipt/")) {
        return { status: 200, text: JSON.stringify({ verdict: "duplicate" }) };
      }
      return request.method === "GET" ? signedReply("good")(request) : accepted();
    };
    const heard: Heard = [];
    const { app } = testGame(analyticsOf(fake, { timeKey: "pub" }), heard).headless();
    const run = await createHeadless(app);
    expect(fake.requests).toHaveLength(0);

    await run.walk([{ at: "home", intent: "learn" }]);
    await drain();
    expect(fake.requests.map(request => request.method)).toEqual(["GET"]);
    expect(app.analytics.status().clock).toBe("server");

    app.lifecycle.push("background");
    await drain();
    expect(app.analytics.status().clock).toBe("counter");
    app.lifecycle.pop("background");
    await drain();
    app.analytics.receipts.check({
      store: "google",
      product: "crystals.small",
      purchase: "G-1",
      proof: "token"
    });
    await drain();

    expect(heard).toEqual([
      { name: "analytics:time", payload: { now: noon, source: "server" } },
      { name: "analytics:time", payload: { now: noon, source: "counter" } },
      { name: "analytics:receipt", payload: { purchase: "G-1", verdict: "duplicate" } }
    ]);
    await run.stop();
  });

  // Bug: a fault of the world makes the clock or a receipt check throw, leave a check without its
  // event, or take a time that was never verified.
  it.each<ChaosKind>([
    "throws",
    "stalls",
    "full",
    "jumps"
  ])("chaos: the clock and receipts.check never throw and every check ends in one unverified event (%s)", async kind => {
    const heard: Heard = [];
    const config = analyticsOf(fakeSeams(), {
      transport: { dev: "send", requestMs: 20 },
      timeKey: "pub"
    });
    const { app } = testGame({ ...config, seams: chaos(kind) }, heard).headless();
    const run = await createHeadless(app);
    await run.walk([{ at: "home", intent: "learn" }]);

    expect(() => {
      app.analytics.receipts.check({ store: "apple", product: "p", purchase: "1", proof: "x" });
      app.lifecycle.push("background");
      app.analytics.receipts.check({ store: "google", product: "p", purchase: "2", proof: "y" });
      app.lifecycle.pop("background");
    }).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 100));

    expect(heard.map(event => event.payload)).toEqual([
      { purchase: "1", verdict: "unverified" },
      { purchase: "2", verdict: "unverified" }
    ]);
    expect(app.analytics.status().clock).toBe("device");
    await expect(run.stop()).resolves.toBeUndefined();
  });

  // Bug: the hooks or the event are not wired: the request never leaves at a rest, the game never
  // hears the answer, or the next session runs under the old id.
  it("forget in an app: a call opens a session under a new id, the request leaves at the next rest under the old id and the game hears the answer", async () => {
    const fake = fakeSeams();
    fake.reply = request =>
      request.url.includes("/v1/forget/")
        ? { status: 200, text: JSON.stringify({ taken: true }) }
        : accepted();
    const heard: Heard = [];
    const { app } = testGame(analyticsOf(fake), heard).headless();
    const run = await createHeadless(app);
    const old = app.analytics.status().player;

    app.analytics.forget();

    expect(app.analytics.status().forget).toBe("pending");
    expect(app.analytics.status().player).toMatch(/^[\w-]{22}$/);
    expect(app.analytics.status().player).not.toBe(old);
    expect(fake.requests).toHaveLength(0);
    await run.walk([{ at: "home", intent: "learn" }]);
    await drain();

    const requests = fake.requests.filter(request => request.url.includes("/v1/forget/"));
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ v: 1, player: old });
    expect(heard).toEqual([{ name: "analytics:forgotten", payload: { taken: true } }]);
    expect(app.analytics.status().forget).toBe("none");
    await run.stop();
  });

  // Bug: a fault of the plugin's world makes forget throw, awaits the network, or loses the game's save.
  it.each<ChaosKind>([
    "throws",
    "stalls",
    "full",
    "jumps"
  ])("chaos: forget never throws under throws, stalls, full and jumps (%s)", async kind => {
    const route = [
      { at: "home", intent: "buy" },
      { at: "home", intent: "toggle" },
      { at: "home", intent: "toggle" }
    ];
    const plain = await play(undefined);
    await plain.run.walk(route);
    const expected = plain.app.model.store.snapshot().player;
    await plain.run.stop();

    const heard: Heard = [];
    const config = analyticsOf(fakeSeams(), { transport: { dev: "send", requestMs: 20 } });
    const { app } = testGame({ ...config, seams: chaos(kind) }, heard).headless();
    const run = await createHeadless(app);
    await run.walk(route);

    let answers: unknown[] = [];
    expect(() => {
      answers = [app.analytics.forget(), app.analytics.forget()];
    }).not.toThrow();
    app.lifecycle.push("background");
    app.lifecycle.pop("background");
    await new Promise(resolve => setTimeout(resolve, 100));

    expect(answers).toEqual([undefined, undefined]);
    expect(app.model.store.snapshot().player).toEqual(expected);
    const reasons = heard.map(event => event.payload);
    if (kind === "throws") {
      expect(reasons).toEqual([
        { taken: false, reason: "no-id" },
        { taken: false, reason: "no-id" }
      ]);
    } else if (kind === "full") {
      expect(reasons).toEqual([
        { taken: false, reason: "storage" },
        { taken: false, reason: "storage" }
      ]);
    } else if (kind === "stalls") {
      expect(reasons).toEqual([{ taken: false, reason: "pending" }]);
      expect(app.analytics.status().forget).toBe("pending");
    }
    await expect(run.stop()).resolves.toBeUndefined();
  });

  // Bug: a game that did not set a project still collects, listens or writes.
  it('with project "" the plugin registers nothing', async () => {
    const fake = fakeSeams();
    const { app, run } = await play(analyticsOf(fake, { project: "" }));
    await run.walk([{ at: "home", intent: "buy" }]);

    expect(() => app.flow.fx.handle("analytics.track", () => undefined)).not.toThrow();
    expect(fake.stored.size).toBe(0);
    expect(app.analytics.status().collecting).toBe(false);
    await run.stop();
    expect(fake.requests).toHaveLength(0);
  });
});

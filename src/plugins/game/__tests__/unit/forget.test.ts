import { describe, expect, it } from "vitest";
import { sign } from "../../../../protocol";
import { createApi } from "../../api-root";
import { dayMs, hourMs } from "../../calendar";
import { createKit, createScope } from "../../kit";
import { createState } from "../../state";
import type { Config, GameContext, Scope } from "../../types";
import {
  accepted,
  configOf,
  drain,
  type Emitted,
  type Fake,
  fakeLog,
  fakeSeams,
  hosted,
  idOf,
  noon,
  openControl,
  type Reply,
  type Request as Seen,
  setup
} from "../fixtures/scope";

/** A forget answer: `reply` for the forget endpoint, a normal accepted answer for packets. */
const forgetReply =
  (reply: Reply) =>
  (request: Seen): Reply =>
    request.url.includes("/v1/forget/") ? reply : accepted();

/** A reply with a JSON body. */
const answer = (body: unknown, status = 200): Reply => ({ status, text: JSON.stringify(body) });

/** The forget requests the fake network saw. */
const forgetsOf = (fake: Fake): Seen[] =>
  fake.requests.filter(request => request.url.includes("/v1/forget/"));

/** The payloads of `analytics:forgotten` a host saw. */
const forgotten = (emitted: Emitted[]) =>
  emitted.filter(event => event.name === "analytics:forgotten").map(event => event.payload);

/** What the plugin logged, as text: every call of every method of the log. */
const logged = (log: object): string =>
  JSON.stringify(Object.values(log).map(spy => (spy as { mock?: { calls: unknown } }).mock?.calls));

/** The stored request, parsed. */
const storedRequest = (fake: Fake) =>
  JSON.parse(fake.stored.get("forget") ?? "null") as {
    id: string;
    since: string;
    pause: { length: number; left: number };
    quietUntil: number;
  } | null;

/**
 * The text of a stored request with no pause and no quiet time.
 *
 * @param id - The player id.
 * @param day - The day of the call.
 * @returns The JSON text under the key `forget`.
 */
const requestText = (id: string, day: string): string =>
  JSON.stringify({ id, since: day, pause: { length: 0, left: 0 }, quietUntil: 0 });

/**
 * One start of the app over the same storage, with a host that records events: the stored state is
 * read, and with `begin` the save is loaded and the session starts.
 *
 * @param fake - The seams, shared across starts.
 * @param patch - Config members to change.
 * @param options - What to do at this start.
 * @param options.start - `false`: a collector that did not start.
 * @param options.begin - `false`: no session starts.
 * @returns The parts of this start.
 */
function boot(
  fake: Fake,
  patch: Partial<Config> = {},
  options: { start?: boolean; begin?: boolean } = {}
) {
  const parts = setup(fake, patch);
  const emitted: Emitted[] = [];
  const host = {
    emit: (name: string, payload: unknown) => {
      emitted.push({ name, payload });
    }
  } as unknown as GameContext;
  const scope: Scope = { ...parts.scope, host };
  const kit = createKit(scope);
  if (options.start !== false) {
    parts.state.core.started = true;
    kit.transport.load();
    kit.forget.load();
  }
  if (options.begin !== false) {
    parts.state.core.consent = true;
    kit.sessions.begin();
  }
  return { ...parts, scope, kit, emitted };
}

/**
 * A started collector behind the public `app.analytics` of `createApi`, so what the API wraps
 * (the guard, the status) is in the test.
 *
 * @param fake - The seams.
 * @returns The API, the kit over the same state, the state and the events.
 */
function apiOf(fake: Fake) {
  const state = createState();
  const emitted: Emitted[] = [];
  const ctx = {
    global: {},
    config: configOf(fake),
    state,
    log: fakeLog(),
    emit: (name: string, payload: unknown) => {
      emitted.push({ name, payload });
    },
    require: () => {
      throw new Error("no engine");
    },
    has: () => false,
    env: { get: () => undefined }
  } as unknown as GameContext;
  const kit = createKit(createScope(ctx));
  const api = createApi(ctx);
  state.core.started = true;
  state.core.consent = true;
  kit.transport.load();
  kit.forget.load();
  kit.sessions.begin();
  return { api, kit, state, emitted };
}

describe("forget", () => {
  // Bug: the history of the id stays on the phone, or the request waits for the analytics switch.
  it("forget: the queue is emptied, the id is removed and the request is sent with consent off and with control.collect false", async () => {
    for (const mode of ["consent", "collect"] as const) {
      const fake = fakeSeams();
      fake.reply = forgetReply(answer({ taken: true }));
      const { kit, state, emitted } = hosted(fake);
      const id = state.identity.player ?? "";
      kit.sessions.announce();
      kit.transport.pack();
      expect(state.transport.queue).toHaveLength(1);
      if (mode === "consent") state.core.consent = false;
      else state.transport.control = { ...state.transport.control, collect: false };

      kit.forget.request();

      expect(state.transport.queue).toEqual([]);
      expect(fake.stored.get("queue")).toBe("[]");
      // With the switch off no id is made; with it on, the new session runs under a new one.
      expect(fake.stored.get("player") ?? "").not.toContain(id);
      expect(state.identity.player).not.toBe(id);
      expect(state.identity.player === undefined).toBe(mode === "consent");
      kit.transport.rest();
      await drain();
      const [sent] = forgetsOf(fake);
      expect(fake.requests).toHaveLength(1);
      expect(JSON.parse(sent?.body ?? "")).toEqual({ v: 1, player: id });
      expect(sent?.url).toBe(
        `https://analytics.test/v1/forget/mm?sig=${sign("k3y", sent?.body ?? "")}`
      );
      expect(forgotten(emitted)).toEqual([{ taken: true }]);
      expect(fake.stored.has("forget")).toBe(false);
    }
  });

  // Bug: with the switch left on the collector stays without a session, or the new session reuses the old id.
  it("forget: with consent left on, forget() itself opens a session under a new id before any edge, and the old request stays pending", () => {
    const fake = fakeSeams();
    const { kit, state } = hosted(fake);
    const old = state.identity.player;
    const oldSession = state.sessions.session?.id;

    kit.forget.request();

    expect(state.sessions.session).toBeDefined();
    expect(state.sessions.session?.id).not.toBe(oldSession);
    expect(state.sessions.session?.player).toBeDefined();
    expect(state.sessions.session?.player).not.toBe(old);
    expect(state.identity.player).toBe(state.sessions.session?.player);
    expect(JSON.parse(fake.stored.get("player") ?? "{}").id).toBe(state.identity.player);
    expect(state.forget.forget?.id).toBe(old);
    expect(storedRequest(fake)?.id).toBe(old);
    expect(fake.requests).toHaveLength(0);
  });

  // Bug: a call before the start begins a session the start never asked for, or the start reuses the removed id.
  it("forget: a call before the start opens no session, and the start opens one under a new id", () => {
    const fake = fakeSeams();
    const old = idOf(90);
    fake.stored.set("player", JSON.stringify({ id: old, month: "2026-12" }));
    const parts = boot(fake, {}, { start: false, begin: false });
    parts.state.core.consent = true;

    parts.kit.forget.request();

    expect(parts.state.sessions.session).toBeUndefined();
    expect(fake.stored.has("player")).toBe(false);
    expect(storedRequest(fake)?.id).toBe(old);
    expect(forgotten(parts.emitted)).toEqual([]);

    parts.state.core.started = true;
    parts.kit.transport.load();
    parts.kit.forget.load();
    parts.kit.sessions.begin();
    expect(parts.state.sessions.session?.player).toMatch(/^[\w-]{22}$/);
    expect(parts.state.sessions.session?.player).not.toBe(old);
    expect(JSON.parse(fake.stored.get("player") ?? "{}").id).toBe(
      parts.state.sessions.session?.player
    );
    expect(parts.state.forget.forget?.id).toBe(old);
  });

  // Bug: a game without a project gets another reason, or a request is stored that nothing can send.
  it('forget: with project "" and no id the reason is no-project', () => {
    const noId = boot(fakeSeams(), { project: "" }, { begin: false });
    noId.kit.forget.request();
    expect(forgotten(noId.emitted)).toEqual([{ taken: false, reason: "no-project" }]);
    expect(noId.fake.stored.has("forget")).toBe(false);

    const withId = boot(fakeSeams(), { project: "" });
    expect(withId.state.identity.player).toBeDefined();
    withId.kit.forget.request();
    expect(forgotten(withId.emitted)).toEqual([{ taken: false, reason: "no-project" }]);
    expect(withId.fake.stored.has("forget")).toBe(false);
    expect(withId.fake.stored.has("player")).toBe(false);
  });

  // Bug: a key that cannot be removed lets the next session run under the id that was asked to be forgotten.
  it("forget: when removing the player key fails, the next session still runs under a new id", () => {
    const fake = fakeSeams();
    fake.seams.storage.remove = key => {
      if (key === "player") throw new Error("the storage refuses a removal");
      fake.stored.delete(key);
    };
    const first = boot(fake);
    const old = first.state.identity.player;

    first.kit.forget.request();

    expect(first.state.sessions.session?.player).not.toBe(old);
    expect(JSON.parse(fake.stored.get("player") ?? "{}").id).toBe(
      first.state.sessions.session?.player
    );

    // The app dies and starts again with the old key back in place.
    fake.stored.set("player", JSON.stringify({ id: old, month: "2026-12" }));
    const second = boot(fake);
    expect(second.state.sessions.session?.player).toBeDefined();
    expect(second.state.sessions.session?.player).not.toBe(old);
  });

  // Bug: the dev log line of the request names the id, or the request leaves a dev page.
  it("forget: the dev log line of a request holds no id", async () => {
    const fake = fakeSeams();
    const { kit, state, log, emitted } = hosted(fake, { transport: { dev: "log" } });
    const id = state.identity.player ?? "";

    kit.forget.request();
    kit.transport.rest();
    await drain();

    expect(log.info).toHaveBeenCalledTimes(1);
    expect(logged(log)).toContain("analytics:forget");
    expect(logged(log)).not.toContain(id);
    expect(fake.requests).toHaveLength(0);
    expect(fake.stored.has("forget")).toBe(false);
    expect(state.forget.forget).toBeUndefined();
    expect(forgotten(emitted)).toEqual([{ taken: false, reason: "dev" }]);
  });

  // Bug: a quiet answer is ignored and the server is asked again at once, or the quiet time is the packets' one.
  it("forget: after taken false no send before quietHours, after 429 none for an hour, after 404 none for a day", async () => {
    const cases = [
      { reply: answer({ taken: false, quietHours: 2 }), wait: 2 * hourMs },
      { reply: answer({}, 429), wait: hourMs },
      { reply: answer({}, 404), wait: dayMs }
    ];
    for (const { reply, wait } of cases) {
      const fake = fakeSeams();
      fake.reply = forgetReply(reply);
      const first = boot(fake);
      first.kit.forget.request();
      first.kit.transport.rest();
      await drain();
      expect(forgetsOf(fake)).toHaveLength(1);
      expect(storedRequest(fake)?.quietUntil).toBe(noon + wait);
      expect(first.state.transport.network.quietUntil).toBe(0);

      first.kit.transport.rest();
      await drain();
      expect(forgetsOf(fake)).toHaveLength(1);

      fake.clock.now = noon + wait - 1;
      const early = boot(fake);
      early.kit.transport.rest();
      await drain();
      expect(forgetsOf(fake)).toHaveLength(1);

      fake.clock.now = noon + wait;
      const late = boot(fake);
      late.kit.transport.rest();
      await drain();
      expect(forgetsOf(fake)).toHaveLength(2);
      expect(forgotten(late.emitted)).toEqual([]);
    }
  });

  // Bug: the request spends one of the packets' sends of the day, so the last packet of the day stays.
  it("forget: a request does not count against packetsPerDay", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const { kit, state } = hosted(fake, { transport: { dev: "send", packetsPerDay: 1 } });

    kit.forget.request();
    kit.transport.rest();
    await drain();
    expect(forgetsOf(fake)).toHaveLength(1);
    expect(state.transport.network.last.sent).toBe(0);

    kit.sessions.announce();
    kit.transport.flush();
    await drain();

    expect(fake.requests.map(request => request.url.includes("/v1/forget/"))).toEqual([
      true,
      false
    ]);
    expect(state.transport.network.last.sent).toBe(1);
  });

  // Bug: a request that was answered but could not be removed is lost, or its event is not heard again.
  it("forget: when removing the request fails after a 200, it is sent again at a later start and the event is emitted again", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    fake.seams.storage.remove = key => {
      if (key === "forget") throw new Error("the storage refuses a removal");
      fake.stored.delete(key);
    };
    const first = boot(fake);
    first.kit.forget.request();
    first.kit.transport.rest();
    await drain();
    expect(forgotten(first.emitted)).toEqual([{ taken: true }]);
    expect(first.state.forget.forget).toBeUndefined();
    expect(fake.stored.has("forget")).toBe(true);

    const second = boot(fake);
    second.kit.transport.rest();
    await drain();

    expect(forgetsOf(fake)).toHaveLength(2);
    expect(forgotten(second.emitted)).toEqual([{ taken: true }]);
  });

  // Bug: the request leaves while a packet is on its way, so two requests run at once.
  it("forget: a packet in flight is answered before the request leaves", async () => {
    // The packet's own answer may be good, a failure (the packets' pause) or a quiet period: the
    // request leaves after each of them.
    for (const packetStatus of [200, 503, 429]) {
      const fake = fakeSeams();
      const gates: (() => void)[] = [];
      fake.seams.fetch = (url, init) => {
        fake.requests.push({ url, method: init.method, body: init.body ?? "" });
        const forgetting = url.includes("/v1/forget/");
        const status = forgetting ? 200 : packetStatus;
        const packetAnswer = accepted();
        const text = forgetting
          ? JSON.stringify({ taken: true })
          : typeof packetAnswer === "string"
            ? ""
            : packetAnswer.text;
        return new Promise(resolve => {
          gates.push(() => {
            resolve({ status, text: () => Promise.resolve(text) });
          });
        });
      };
      const { kit, emitted } = hosted(fake);
      kit.transport.rest();
      kit.sessions.announce();
      kit.transport.flush();
      expect(fake.requests).toHaveLength(1);

      kit.forget.request();
      expect(fake.requests).toHaveLength(1);

      gates[0]?.();
      await drain();
      expect(fake.requests.map(request => request.url.includes("/v1/forget/"))).toEqual([
        false,
        true
      ]);
      gates[1]?.();
      await drain();
      expect(forgotten(emitted)).toEqual([{ taken: true }]);
    }
  });

  // Bug: a record or a packet of the old session leaves under the id that was asked to be forgotten.
  it("forget: records in the buffer and the open session never leave under the old id", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const { kit, state } = hosted(fake);
    const old = state.identity.player ?? "";
    kit.records.track({ name: "album.packOpened", fields: { rarity: "rare", fresh: true } });
    kit.sessions.announce();
    kit.transport.pack();
    kit.records.track({ name: "album.packOpened", fields: { rarity: "common", fresh: false } });
    expect(state.transport.queue).toHaveLength(1);
    expect(state.records.buffer).toHaveLength(1);

    kit.forget.request();

    expect(state.records.buffer).toEqual([]);
    expect(state.transport.queue).toEqual([]);
    kit.records.track({ name: "album.packOpened", fields: { rarity: "common", fresh: true } });
    kit.transport.rest();
    kit.transport.flush();
    await drain();

    const packets = fake.requests.filter(request => request.url.includes("/v1/ingest/"));
    expect(packets.length).toBeGreaterThan(0);
    for (const packet of packets) {
      expect(packet.body).not.toContain(old);
      expect((JSON.parse(packet.body) as { player: { id: string } }).player.id).toBe(
        state.identity.player
      );
    }
    expect(JSON.parse(forgetsOf(fake)[0]?.body ?? "{}")).toEqual({ v: 1, player: old });
  });

  // Bug: an ending row is emitted twice or keeps the request, or a kept row ends it or speaks.
  it("forget: the three ending rows of the outcomes table emit once and remove the request, the four kept rows emit nothing", async () => {
    const ending: [Reply, (id: string) => unknown][] = [
      [answer({ taken: true }), () => ({ taken: true })],
      ...[400, 401, 413].map((status): [Reply, (id: string) => unknown] => [
        answer({}, status),
        id => ({ taken: false, reason: "refused", id })
      ])
    ];
    for (const [reply, event] of ending) {
      const fake = fakeSeams();
      fake.reply = forgetReply(reply);
      const { kit, state, emitted } = hosted(fake);
      const id = state.identity.player ?? "";
      kit.forget.request();
      kit.transport.rest();
      await drain();
      kit.transport.rest();
      await drain();
      expect(forgotten(emitted)).toEqual([event(id)]);
      expect(fake.stored.has("forget")).toBe(false);
      expect(state.forget.forget).toBeUndefined();
      expect(forgetsOf(fake)).toHaveLength(1);
    }

    const fakeOld = fakeSeams();
    fakeOld.stored.set(
      "forget",
      JSON.stringify({
        id: idOf(60),
        since: "2025-10-05",
        pause: { length: 0, left: 0 },
        quietUntil: 0
      })
    );
    const expired = boot(fakeOld);
    expired.kit.transport.rest();
    expired.kit.transport.rest();
    await drain();
    expect(forgotten(expired.emitted)).toEqual([{ taken: false, reason: "expired" }]);
    expect(fakeOld.stored.has("forget")).toBe(false);
    expect(fakeOld.requests).toHaveLength(0);

    const kept: Reply[] = [
      answer({ taken: false, quietHours: 1 }),
      answer({}, 429),
      answer({}, 404),
      answer({}, 500),
      answer("not an answer")
    ];
    for (const reply of kept) {
      const fake = fakeSeams();
      fake.reply = forgetReply(reply);
      const { kit, state, emitted } = hosted(fake);
      kit.forget.request();
      kit.transport.rest();
      await drain();
      expect(forgotten(emitted)).toEqual([]);
      expect(fake.stored.has("forget")).toBe(true);
      expect(state.forget.forget).toBeDefined();
    }
    const dead = fakeSeams();
    dead.reply = () => "reject";
    const lost = hosted(dead);
    lost.kit.forget.request();
    lost.kit.transport.rest();
    await drain();
    expect(forgotten(lost.emitted)).toEqual([]);
    expect(lost.state.forget.forget).toBeDefined();
  });

  // Bug: the term is counted from the id's month or off by one, so a live request is dropped or an old one is kept.
  it("forget: a request whose since is 14 months back ends as expired, one of 13 months does not, and one for an id made 12 months ago and asked today does not", async () => {
    const old = fakeSeams();
    old.stored.set("forget", requestText(idOf(61), "2025-10-05"));
    const fourteen = boot(old);
    fourteen.kit.transport.rest();
    await drain();
    expect(forgotten(fourteen.emitted)).toEqual([{ taken: false, reason: "expired" }]);
    expect(old.requests).toHaveLength(0);

    const recent = fakeSeams();
    recent.reply = forgetReply(answer({ taken: true }));
    recent.stored.set("forget", requestText(idOf(61), "2025-11-05"));
    const thirteen = boot(recent);
    thirteen.kit.transport.rest();
    await drain();
    expect(forgetsOf(recent)).toHaveLength(1);
    expect(forgotten(thirteen.emitted)).toEqual([{ taken: true }]);

    const made = fakeSeams();
    made.reply = forgetReply(answer({ taken: true }));
    made.stored.set("player", JSON.stringify({ id: idOf(62), month: "2025-12" }));
    const twelve = boot(made);
    expect(twelve.state.identity.player).toBe(idOf(62));
    twelve.kit.forget.request();
    expect(twelve.state.forget.forget?.since).toBe("2026-12-05");
    twelve.kit.transport.rest();
    await drain();
    expect(JSON.parse(forgetsOf(made)[0]?.body ?? "{}")).toEqual({ v: 1, player: idOf(62) });
    expect(forgotten(twelve.emitted)).toEqual([{ taken: true }]);
  });

  // Bug: the id leaks into an event or a log line other than the refusal the game shows to the player.
  it("forget: a refused request emits the id, and no other forget event or forget log line holds one", async () => {
    const refused = fakeSeams();
    refused.reply = forgetReply(answer({}, 401));
    const one = hosted(refused);
    const id = one.state.identity.player ?? "";
    one.kit.forget.request();
    one.kit.transport.rest();
    await drain();
    expect(forgotten(one.emitted)).toEqual([{ taken: false, reason: "refused", id }]);
    expect(logged(one.log)).not.toContain(id);

    const replies = [
      answer({ taken: true }),
      answer({ taken: false, quietHours: 1 }),
      answer({}, 429),
      answer({}, 404),
      answer({}, 500)
    ];
    for (const reply of replies) {
      const fake = fakeSeams();
      fake.reply = forgetReply(reply);
      const parts = hosted(fake);
      const own = parts.state.identity.player ?? "";
      parts.kit.forget.request();
      parts.kit.forget.request();
      parts.kit.transport.rest();
      await drain();
      expect(JSON.stringify(forgotten(parts.emitted))).not.toContain(own);
      expect(logged(parts.log)).not.toContain(own);
    }

    const dev = hosted(fakeSeams(), { transport: { dev: "log" } });
    const devId = dev.state.identity.player ?? "";
    dev.kit.forget.request();
    expect(JSON.stringify(forgotten(dev.emitted))).not.toContain(devId);
    expect(logged(dev.log)).not.toContain(devId);

    const full = fakeSeams();
    const refusing = hosted(full);
    const fullId = refusing.state.identity.player ?? "";
    full.seams.storage.set = () => {
      throw new Error("the storage is full");
    };
    refusing.kit.forget.request();
    expect(forgotten(refusing.emitted)).toEqual([{ taken: false, reason: "storage" }]);
    expect(logged(refusing.log)).not.toContain(fullId);

    const stale = fakeSeams();
    stale.stored.set(
      "forget",
      JSON.stringify({
        id: idOf(63),
        since: "2025-01-05",
        pause: { length: 0, left: 0 },
        quietUntil: 0
      })
    );
    const expired = boot(stale);
    expired.kit.transport.rest();
    expect(JSON.stringify(forgotten(expired.emitted))).not.toContain(idOf(63));
    expect(logged(expired.log)).not.toContain(idOf(63));
  });

  // Bug: an app killed inside the local part keeps packets or a trail of the old id and sends them.
  it("forget: an app that died after writing the request finishes the local part on the next load before collecting", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const old = idOf(70);
    fake.stored.set("player", JSON.stringify({ id: old, month: "2026-12" }));
    fake.stored.set(
      "forget",
      JSON.stringify({ id: old, since: "2026-12-05", pause: { length: 0, left: 0 }, quietUntil: 0 })
    );
    fake.stored.set(
      "queue",
      JSON.stringify([
        { day: "2026-12-05", body: JSON.stringify({ packet: "p-old", player: { id: old } }) }
      ])
    );
    fake.stored.set(
      "trail",
      JSON.stringify({
        id: "s-old",
        start: noon,
        t: 5,
        background: false,
        error: false,
        kept: true
      })
    );

    const { kit, state } = boot(fake);

    expect(state.transport.queue).toEqual([]);
    expect(fake.stored.get("queue")).toBe("[]");
    expect(state.records.buffer).toEqual([]);
    expect(state.sessions.session?.player).not.toBe(old);
    expect(JSON.parse(fake.stored.get("player") ?? "{}").id).toBe(state.sessions.session?.player);
    kit.transport.rest();
    await drain();
    expect(fake.requests.filter(request => request.url.includes("/v1/ingest/"))).toEqual([]);
    expect(forgetsOf(fake)).toHaveLength(1);
  });

  // Bug: the request waits behind the pause or the quiet time of the packets.
  it("forget: the request is sent while packets are paused or quiet", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const old = idOf(71);
    fake.stored.set(
      "forget",
      JSON.stringify({ id: old, since: "2026-12-05", pause: { length: 0, left: 0 }, quietUntil: 0 })
    );
    fake.stored.set(
      "control",
      JSON.stringify({
        control: openControl(),
        quietUntil: noon + dayMs,
        pause: { length: 4, left: 2 }
      })
    );
    fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: '{"packet":"p-1"}' }]));
    const { kit, state, emitted } = boot(fake);
    expect(state.transport.network.held).toBe(true);

    kit.transport.rest();
    await drain();

    expect(fake.requests.map(request => request.url.includes("/v1/forget/"))).toEqual([true]);
    expect(forgotten(emitted)).toEqual([{ taken: true }]);
    expect(state.transport.network.pause).toEqual({ length: 4, left: 1 });
  });

  // Bug: a reason is missing or wrong, a request is stored that cannot be sent, or a refused store loses half the local part.
  it("forget: no id, no project, dev mode and a storage that refuses each emit their reason and send nothing", async () => {
    const noId = boot(fakeSeams(), {}, { begin: false });
    noId.kit.forget.request();
    noId.kit.transport.rest();

    const noProject = boot(fakeSeams(), { project: "" });
    noProject.kit.forget.request();
    noProject.kit.transport.rest();

    const dev = boot(fakeSeams(), { transport: { dev: "log" } });
    dev.kit.forget.request();
    dev.kit.transport.rest();

    const refusing = fakeSeams();
    const full = boot(refusing);
    const before = { session: full.state.sessions.session, player: full.state.identity.player };
    refusing.seams.storage.set = (key, value) => {
      if (key === "forget") throw new Error("the storage is full");
      refusing.stored.set(key, value);
    };
    full.kit.sessions.announce();
    full.kit.transport.pack();
    expect(full.state.transport.queue).toHaveLength(1);
    full.kit.forget.request();
    // The packet waits as it did: the local part was not done.
    expect(full.state.transport.queue).toHaveLength(1);
    full.kit.transport.rest();
    await drain();

    expect(forgotten(noId.emitted)).toEqual([{ taken: false, reason: "no-id" }]);
    expect(forgotten(noProject.emitted)).toEqual([{ taken: false, reason: "no-project" }]);
    expect(forgotten(dev.emitted)).toEqual([{ taken: false, reason: "dev" }]);
    expect(forgotten(full.emitted)).toEqual([{ taken: false, reason: "storage" }]);
    for (const parts of [noId, noProject, dev, full]) {
      expect(forgetsOf(parts.fake)).toEqual([]);
      expect(parts.state.forget.forget).toBeUndefined();
    }
    for (const parts of [noId, noProject, dev]) expect(parts.fake.requests).toEqual([]);
    // Nothing of the local part was done when the request could not be stored.
    expect(full.state.sessions.session).toBe(before.session);
    expect(full.state.identity.player).toBe(before.player);
    expect(refusing.stored.has("player")).toBe(true);
  });

  // Bug: a second call replaces the request (and its id), or the status does not show that one waits.
  it("forget: a second call while pending emits pending, changes nothing and status says pending", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const { api, kit, state, emitted } = apiOf(fake);
    expect(api.status().forget).toBe("none");
    const old = state.identity.player;

    api.forget();
    const request = state.forget.forget;
    const text = fake.stored.get("forget");
    const player = state.identity.player;
    const session = state.sessions.session;
    expect(api.status().forget).toBe("pending");

    api.forget();

    expect(forgotten(emitted)).toEqual([{ taken: false, reason: "pending" }]);
    expect(state.forget.forget).toBe(request);
    expect(fake.stored.get("forget")).toBe(text);
    expect(state.identity.player).toBe(player);
    expect(state.sessions.session).toBe(session);
    expect(request?.id).toBe(old);
    expect(api.status().forget).toBe("pending");

    kit.transport.rest();
    await drain();
    expect(api.status().forget).toBe("none");
  });

  // Bug: a failed send moves the packets' pause, or the pause does not grow or does not survive a start.
  it("forget: the request survives a restart; a failed send follows the growing pause and does not move the packets' pause", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({}, 500));

    const first = boot(fake);
    first.kit.forget.request();
    first.kit.transport.rest();
    await drain();
    expect(forgetsOf(fake)).toHaveLength(1);
    expect(storedRequest(fake)?.pause).toEqual({ length: 1, left: 0 });
    expect(first.state.transport.network.pause).toEqual({ length: 0, left: 0 });
    expect(first.state.transport.network.held).toBe(false);

    const second = boot(fake);
    second.kit.transport.rest();
    await drain();
    expect(forgetsOf(fake)).toHaveLength(2);
    expect(storedRequest(fake)?.pause).toEqual({ length: 2, left: 1 });

    const third = boot(fake);
    third.kit.transport.rest();
    await drain();
    expect(forgetsOf(fake)).toHaveLength(2);
    expect(storedRequest(fake)?.pause).toEqual({ length: 2, left: 0 });

    const fourth = boot(fake);
    fourth.kit.transport.rest();
    await drain();
    expect(forgetsOf(fake)).toHaveLength(3);
    expect(storedRequest(fake)?.pause).toEqual({ length: 4, left: 3 });
    expect(fourth.state.transport.network.pause).toEqual({ length: 0, left: 0 });
    expect(fake.stored.has("control")).toBe(false);
  });

  // Bug: a blown fuse skips the local part and leaves the id on the phone, or sends the request anyway.
  it("forget: with a blown fuse the id is still removed and the request waits", async () => {
    const fake = fakeSeams();
    fake.reply = forgetReply(answer({ taken: true }));
    const { api, kit, state, emitted } = apiOf(fake);
    kit.sessions.announce();
    kit.transport.pack();
    const old = state.identity.player;
    state.guard.failures = 3;

    api.forget();
    kit.transport.rest();
    await drain();

    expect(old).toBeDefined();
    expect(fake.stored.get("player")).not.toContain(old);
    expect(state.identity.player).not.toBe(old);
    expect(state.sessions.session).toBeUndefined();
    expect(state.transport.queue).toEqual([]);
    expect(storedRequest(fake)?.id).toBe(old);
    expect(fake.requests).toEqual([]);
    expect(forgotten(emitted)).toEqual([]);
    expect(api.status()).toMatchObject({ fuse: true, forget: "pending" });
  });
});

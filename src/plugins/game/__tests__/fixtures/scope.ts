/**
 * @file Fakes for the module tests: the test schema, seams that record requests and keep storage in
 * a `Map`, a hand-moved wall clock and tick counter, and a scope with its kit.
 */
import type { LogApi } from "@moku-labs/common/browser";
import { vi } from "vitest";
import type { Control } from "../../../../protocol";
import { defineSchema } from "../../../../protocol";
import { createKit, createScope, type Kit } from "../../kit";
import { createState } from "../../state";
import type { Config, GameContext, GameTeardownContext, Scope, Seams } from "../../types";

/** The schema of the tests: a value in every list, a progress path, consent and support. */
export const schema = defineSchema({
  version: "1-0-0",
  game: "memory-missing",
  progress: { tutorial: { steps: ["talk", "pan", "deliver"], path: ["tutorial", "step"] } },
  economy: { crystals: ["wallet", "crystals"] },
  offers: ["starter", "weekly"],
  products: ["crystals.small", "crystals.big"],
  where: { "shop/buyDeal": "shop.deal" },
  consent: ["settings", "analytics"],
  support: { address: "help@kitto.studio", subject: "Memory Missing" },
  log: { "save.failed": { code: "number" } },
  events: { "album.packOpened": { rarity: ["common", "rare"], fresh: "boolean" } }
});

/** 2026-12-05T12:00:00Z. */
export const noon = Date.UTC(2026, 11, 5, 12);

/** One day in milliseconds. */
export const day = 86_400_000;

/** What the fake fetch does with a request. */
export type Reply = { status: number; text: string } | "stall" | "reject";

/** One request the fake fetch saw. */
export type Request = { url: string; method: string; body: string };

/** Seams with handles a test moves. */
export type Fake = {
  seams: Seams;
  stored: Map<string, string>;
  requests: Request[];
  reply: (request: Request) => Reply;
  clock: { now: number; ticks: number };
  ids: string[];
};

/**
 * A valid player id made from a number: 22 characters of `[A-Za-z0-9_-]`.
 *
 * @param n - The number.
 * @returns The id.
 */
export const idOf = (n: number): string => `R${String(n).padStart(21, "0")}`;

/** The default control of contract 02. */
export const openControl = (): Control => ({
  collect: true,
  sample: 1,
  // oxlint-disable-next-line unicorn/no-null -- the wire value of contract 02
  only: null,
  off: [],
  quietHours: 0
});

/**
 * An ingest answer `200` `accepted`.
 *
 * @param patch - Fields to change.
 * @returns The reply.
 */
export const accepted = (patch: Record<string, unknown> = {}): Reply => ({
  status: 200,
  text: JSON.stringify({
    status: "accepted",
    day: "2026-12-05",
    control: openControl(),
    time: { now: noon, nonce: "p-1", sig: "c2ln" },
    ...patch
  })
});

/**
 * Seams over memory: storage in a `Map`, a clock and a tick counter a test moves, ids from a list
 * (then numbered ones), and a fetch that records the request and answers with `reply`.
 *
 * @returns The fake and its handles.
 */
export function fakeSeams(): Fake {
  let counter = 0;
  const fake: Fake = {
    stored: new Map(),
    requests: [],
    reply: () => accepted(),
    clock: { now: noon, ticks: 1000 },
    ids: [],
    seams: {
      fetch: (url, init) => {
        const request = { url, method: init.method, body: init.body ?? "" };
        fake.requests.push(request);
        const reply = fake.reply(request);
        if (reply === "stall") return new Promise(() => undefined);
        if (reply === "reject") return Promise.reject(new TypeError("network"));
        return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.text) });
      },
      storage: {
        // oxlint-disable-next-line unicorn/no-null -- the storage seam answers null, as localStorage does
        get: key => fake.stored.get(key) ?? null,
        set: (key, value) => {
          fake.stored.set(key, value);
        },
        remove: key => {
          fake.stored.delete(key);
        }
      },
      now: () => fake.clock.now,
      ticks: () => fake.clock.ticks,
      random: () => {
        counter += 1;
        return fake.ids.shift() ?? idOf(counter);
      },
      verify: () => Promise.resolve(false),
      device: () => ({
        platform: "android",
        os: "14",
        device: "SM-A266B",
        ramGb: 4,
        locale: "ru",
        region: "UA"
      })
    }
  };
  return fake;
}

/**
 * A log whose methods are spies.
 *
 * @returns The log.
 */
export function fakeLog(): LogApi {
  const log = {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: vi.fn(() => []),
    expect: vi.fn(),
    addSink: vi.fn(),
    reset: vi.fn(),
    clearSinks: vi.fn()
  };
  return log as unknown as LogApi;
}

/**
 * The config of a module test.
 *
 * @param fake - The seams.
 * @param patch - Config members to change.
 * @returns The config.
 */
export function configOf(fake: Fake, patch: Partial<Config> = {}): Config {
  return {
    project: "mm",
    endpoint: "https://analytics.test",
    key: "k3y",
    timeKey: "",
    version: "1.0.3",
    build: 31,
    commit: "",
    schema,
    transport: { dev: "send" },
    sessions: { backgroundSeconds: 30 },
    seams: fake.seams,
    ...patch
  };
}

/**
 * A scope over fresh state with a spy log and no host, and its kit.
 *
 * @param fake - The seams.
 * @param patch - Config members to change.
 * @returns The scope and the kit.
 */
export function setup(fake: Fake = fakeSeams(), patch: Partial<Config> = {}) {
  const state = createState();
  const teardown: GameTeardownContext = { global: {}, config: configOf(fake, patch), state };
  const bare = createScope(teardown);
  const log = fakeLog();
  const scope: Scope = { ...bare, log };
  const kit: Kit = createKit(scope);
  return { fake, scope, kit, state, log };
}

/**
 * A started collector with consent on and an open session, as after the save loaded.
 *
 * @param fake - The seams.
 * @param patch - Config members to change.
 * @returns The scope and the kit.
 */
export function started(fake: Fake = fakeSeams(), patch: Partial<Config> = {}) {
  const parts = setup(fake, patch);
  parts.state.core.started = true;
  parts.state.core.consent = true;
  parts.kit.transport.load();
  parts.kit.sessions.begin();
  return parts;
}

/**
 * A verify seam that accepts only the signature `"good"` and records what it was asked. Set it
 * before the scope is made: `settings` copies the seams then.
 *
 * @param fake - The seams.
 * @returns The questions it was asked.
 */
export function signing(fake: Fake) {
  const asked: { key: string; text: string; sig: string }[] = [];
  fake.seams.verify = (key, text, sig) => {
    asked.push({ key, text, sig });
    return Promise.resolve(sig === "good");
  };
  return asked;
}

/**
 * The nonce a request carries: the `nonce` of a time URL or the `packet` of an ingest body.
 *
 * @param request - The request the fake fetch saw.
 * @returns The nonce.
 */
export const nonceOf = (request: Request): string =>
  request.method === "GET"
    ? (new URL(request.url).searchParams.get("nonce") ?? "")
    : (JSON.parse(request.body) as { packet: string }).packet;

/**
 * A reply that signs the server time with the nonce the request carried: the time endpoint answers
 * the signed time, the ingest endpoint an accepted answer that carries it.
 *
 * @param signature - The signature to put on it.
 * @param now - The server time.
 * @returns The reply function.
 */
export const signedReply =
  (signature: string, now = noon) =>
  (request: Request): Reply => {
    const time = { now, nonce: nonceOf(request), sig: signature };
    return request.method === "GET"
      ? { status: 200, text: JSON.stringify(time) }
      : accepted({ time });
  };

/** One event the fake host emitted. */
export type Emitted = { name: string; payload: unknown };

/**
 * A started collector whose scope has a host that records every `emit`, so a module that emits can
 * be read without an engine.
 *
 * @param fake - The seams.
 * @param patch - Config members to change.
 * @returns The scope, the kit, the state and the emitted events.
 */
export function hosted(fake: Fake = fakeSeams(), patch: Partial<Config> = {}) {
  const parts = started(fake, patch);
  const emitted: Emitted[] = [];
  const host = {
    emit: (name: string, payload: unknown) => {
      emitted.push({ name, payload });
    }
  } as unknown as GameContext;
  const scope: Scope = { ...parts.scope, host };
  return { ...parts, scope, kit: createKit(scope), emitted };
}

/** Lets pending promises run out. */
export const drain = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

/**
 * The packets the fake fetch saw (the requests to the ingest endpoint), parsed.
 *
 * @param fake - The seams.
 * @returns The bodies as objects.
 */
export const sentPackets = (fake: Fake): Record<string, unknown>[] =>
  fake.requests
    .filter(request => request.url.includes("/v1/ingest/"))
    .map(request => JSON.parse(request.body) as Record<string, unknown>);

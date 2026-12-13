import { describe, expect, it } from "vitest";
import type { Packet } from "../../../../protocol";
import { limits } from "../../../../protocol";
import { createApi } from "../../api-root";
import { applyConsent } from "../../records/consent";
import { createState, unreportedOf } from "../../state";
import type { GameContext, State } from "../../types";
import { configOf, type Fake, fakeLog, fakeSeams, hosted, setup, started } from "../fixtures/scope";

const offerShown = { name: "offer.shown", fields: { offer: "starter", where: "other" } };
const unknown = { name: "nope.never", fields: {} };

/**
 * The parsed body of the newest queued packet.
 *
 * @param state - The plugin state.
 * @returns The packet.
 */
const lastBody = (state: State): Packet =>
  JSON.parse(state.transport.queue.at(-1)?.body ?? "{}") as Packet;

/**
 * One start of the app over the same storage, up to its load: the collector started with consent
 * on, the stored state read, no session yet.
 *
 * @param fake - The seams, shared across starts.
 * @returns The parts of this start.
 */
const load = (fake: Fake) => {
  const parts = setup(fake);
  parts.state.core.started = true;
  parts.state.core.consent = true;
  parts.kit.transport.load();
  return parts;
};

/**
 * One start that loads, opens a session, takes one record and packs it.
 *
 * @param fake - The seams, shared across starts.
 * @returns The parts of this start and the body it packed.
 */
const startAndPack = (fake: Fake) => {
  const parts = load(fake);
  parts.kit.sessions.begin();
  parts.kit.records.track(offerShown);
  parts.kit.transport.pack();
  return { ...parts, body: lastBody(parts.state) };
};

/**
 * A storage whose `set` and `remove` of the key `losses` throw while the switches say so, and
 * which records every call that names the key.
 *
 * @param fake - The seams; set before the scope is made.
 * @returns The switches and the calls.
 */
const refusing = (fake: Fake) => {
  const refuse = { set: false, remove: false };
  const calls: string[] = [];
  const { get, set, remove } = fake.seams.storage;
  fake.seams.storage = {
    get: key => {
      if (key === "losses") calls.push("get");
      return get(key);
    },
    set: (key, value) => {
      if (key === "losses") calls.push("set");
      if (key === "losses" && refuse.set) throw new Error("the storage is full");
      set(key, value);
    },
    remove: key => {
      if (key === "losses") calls.push("remove");
      if (key === "losses" && refuse.remove) throw new Error("the storage refuses a removal");
      remove(key);
    }
  };
  return { refuse, calls };
};

/**
 * Stores counts under `losses` as a start that saved them would: two unknown names and a
 * checkpoint (a pack with an empty buffer).
 *
 * @param fake - The seams.
 * @returns The parts of that start.
 */
const saveTwo = (fake: Fake) => {
  const parts = started(fake);
  parts.kit.records.track(unknown);
  parts.kit.records.track(unknown);
  parts.kit.transport.pack();
  return parts;
};

describe("losses kept on the phone", () => {
  // Bug: the counter living in memory only, the lower bound the intake names.
  it("counts not yet reported survive an app kill", () => {
    const fake = fakeSeams();
    saveTwo(fake);
    expect(JSON.parse(fake.stored.get("losses") ?? "")).toEqual({ "records.unknown": 2 });

    const second = load(fake);
    expect(fake.stored.has("losses")).toBe(false);
    expect(second.state.core.dropped).toBe(0);
    second.kit.sessions.begin();
    second.kit.records.track(offerShown);
    second.kit.transport.pack();
    const body = lastBody(second.state);
    expect(body.dropped).toBe(2);
    expect(body.droppedBy).toEqual({ "records.unknown": 2 });
    expect(second.state.core.dropped).toBe(0);
    expect(fake.stored.has("losses")).toBe(false);
  });

  // Bug: a kill between the two writes reporting the same losses twice.
  it("the counts are never in the key and in a queued packet at once", () => {
    const fake = fakeSeams();
    const seen: { key: string; value: string; losses: boolean }[] = [];
    const { set } = fake.seams.storage;
    fake.seams.storage.set = (key, value) => {
      seen.push({ key, value, losses: fake.stored.has("losses") });
      set(key, value);
    };
    saveTwo(fake);

    // A checkpoint before any packet writes the carried counts back (the session opens after it:
    // its first record ends the session the kill left open).
    const second = load(fake);
    second.kit.transport.pack();
    expect(JSON.parse(fake.stored.get("losses") ?? "")).toEqual({ "records.unknown": 2 });
    second.kit.sessions.begin();
    second.kit.records.track(offerShown);
    second.kit.transport.pack();
    const queued = seen.filter(call => call.key === "queue" && call.value.includes("droppedBy"));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.losses).toBe(false);

    expect(startAndPack(fake).body).not.toHaveProperty("droppedBy");
  });

  // Bug: the same stored counts reported by every start of a phone whose storage refuses deletes;
  // a second report that repeats past the one start.
  it("a storage that will not let the key go gives its counts to nobody", () => {
    const stuck = fakeSeams();
    const { refuse } = refusing(stuck);
    stuck.stored.set("losses", JSON.stringify({ "records.unknown": 2 }));
    refuse.set = true;
    refuse.remove = true;
    for (let start = 0; start < 2; start += 1) {
      const parts = startAndPack(stuck);
      expect(unreportedOf(parts.state)).not.toHaveProperty("records.unknown");
      expect(parts.body.droppedBy).not.toHaveProperty("records.unknown");
    }

    const written = fakeSeams();
    const removal = refusing(written);
    written.stored.set("losses", JSON.stringify({ "records.unknown": 2 }));
    removal.refuse.remove = true;
    const carried = load(written);
    expect(written.stored.get("losses")).toBe("{}");
    expect(unreportedOf(carried.state)).toEqual({ "records.unknown": 2 });
    expect(unreportedOf(load(written).state)).toEqual({});
  });

  // Bug: a report repeated past the one start the spec allows after a failed erase.
  it("after a failed erase the counts are reported once more, never again", () => {
    for (const reporter of ["pack", "clear"] as const) {
      const fake = fakeSeams();
      const { refuse } = refusing(fake);
      const first = saveTwo(fake);
      refuse.set = true;
      refuse.remove = true;
      if (reporter === "pack") {
        first.kit.records.track(offerShown);
        first.kit.transport.pack();
        expect(lastBody(first.state).droppedBy).toEqual({ "records.unknown": 2 });
      } else {
        first.kit.transport.clear();
      }
      expect(fake.stored.has("losses")).toBe(true);

      refuse.set = false;
      refuse.remove = false;
      const second = startAndPack(fake);
      expect(second.body.droppedBy).toEqual({ "records.unknown": 2 });
      expect(fake.stored.has("losses")).toBe(false);
      expect(startAndPack(fake).body).not.toHaveProperty("droppedBy");
    }
  });

  // Bug: a failed write that calls itself through `drop`; a throw into the game; a fuse blown by
  // a full disk.
  it("a failed write of the counts is one storage failure and nothing more", () => {
    const fake = fakeSeams();
    const { refuse, calls } = refusing(fake);
    refuse.set = true;
    const { kit, state } = started(fake);
    kit.records.track(unknown);
    expect(() => kit.transport.pack()).not.toThrow();
    expect(state.core.lost["failures.storage"]).toBe(1);
    expect(calls.filter(call => call === "set")).toHaveLength(1);
    expect(() => kit.transport.pack()).not.toThrow();
    expect(state.core.lost["failures.storage"]).toBe(2);
    expect(calls.filter(call => call === "set")).toHaveLength(2);
    expect(state.guard.failures).toBe(0);
  });

  // Bug: a storage write on every pack of every phone.
  it("a phone that loses nothing reads the key once and never writes it", () => {
    const fake = fakeSeams();
    const { calls } = refusing(fake);
    const { kit } = started(fake);
    for (let pack = 0; pack < 3; pack += 1) {
      kit.records.track(offerShown);
      kit.transport.pack();
    }
    expect(calls).toEqual(["get"]);
  });

  // Bug: counts of the forgotten id sent under the new one; a write while the player said no.
  it("the player's will clears the counts", () => {
    const fake = fakeSeams();
    const { kit, state, scope } = saveTwo(fake);
    expect(fake.stored.has("losses")).toBe(true);
    applyConsent(scope, kit, false);
    expect(fake.stored.has("losses")).toBe(false);
    kit.records.track(unknown);
    kit.transport.flush();
    expect(fake.stored.has("losses")).toBe(false);
    applyConsent(scope, kit, true);
    kit.records.track(offerShown);
    kit.transport.pack();
    // Only the loss counted while the switch was off; none from before it.
    expect(lastBody(state).droppedBy).toEqual({ "records.unknown": 1 });

    const forgetting = fakeSeams();
    const parts = hosted(forgetting);
    parts.kit.records.track(unknown);
    parts.kit.transport.pack();
    expect(forgetting.stored.has("losses")).toBe(true);
    const oldId = parts.state.sessions.session?.player;
    parts.kit.forget.request();
    expect(forgetting.stored.has("losses")).toBe(false);
    parts.kit.records.track(offerShown);
    parts.kit.transport.pack();
    const body = lastBody(parts.state);
    expect(body.player.id).not.toBe(oldId);
    expect(body).not.toHaveProperty("droppedBy");

    const off = fakeSeams();
    const ctx = {
      global: {},
      config: configOf(off, { project: "" }),
      state: createState(),
      log: fakeLog(),
      emit: () => undefined,
      require: () => {
        throw new Error("no engine");
      },
      has: () => false,
      env: { get: () => undefined }
    } as unknown as GameContext;
    const api = createApi(ctx);
    api.track(unknown);
    api.forget();
    expect(off.stored.has("losses")).toBe(false);
  });

  // Bug: `other` or a hand-written name sent by a game; `NaN` in a packet (it would not be one).
  it.each([
    ["text that is not JSON", "{not json"],
    ["null", "null"],
    ["an array", "[2]"],
    ["a negative count", '{"records.unknown":-1}'],
    ["a fractional count", '{"records.unknown":1.5}'],
    ["a count of 0", '{"records.unknown":0}'],
    ["a count as text", '{"records.unknown":"2"}'],
    ["the key other", '{"other":3}'],
    ["an unknown key", '{"records.shiny":3}']
  ])("a stored value of %s is not carried, and the key is taken out", (_kind, text) => {
    const fake = fakeSeams();
    fake.stored.set("losses", text);
    const { state } = load(fake);
    expect(unreportedOf(state)).toEqual({});
    expect(fake.stored.has("losses")).toBe(false);
  });

  // Bug: one bad entry losing the good ones beside it; a stored huge count sent as it is.
  it("a good entry beside a bad one is carried, and a count past the cap is carried as the cap", () => {
    const fake = fakeSeams();
    fake.stored.set(
      "losses",
      JSON.stringify({ "records.unknown": 2, other: 5, "fields.removed": -1, "records.fit": 2e9 })
    );
    const { state } = load(fake);
    expect(unreportedOf(state)).toEqual({ "records.unknown": 2, "records.fit": limits.lossCount });
    expect(fake.stored.has("losses")).toBe(false);
  });
});

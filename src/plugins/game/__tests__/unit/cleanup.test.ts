/* oxlint-disable unicorn/no-null -- `null` is the payload of a flow edge under test */
import { describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { createHooks } from "../../lifecycle";
import { createLogSink } from "../../records/sink";
import type { GameContext, GameHooks } from "../../types";
import { type Fake, fakeLog, fakeSeams, started } from "../fixtures/scope";

/** A flow edge, its document patches given. */
const edgeOf = (doc: unknown[]) =>
  ({
    node: "shop",
    outcome: "buyDeal",
    next: "home",
    payload: null,
    patches: { doc, session: [] }
  }) as unknown as Parameters<GameHooks["flow:edge"]>[0];

/**
 * The hooks over a started collector, with a model whose save the test sets.
 *
 * @param fake - The seams.
 * @returns The hooks, the parts, the save and the snapshot spy.
 */
const hooksOf = (fake: Fake = fakeSeams()) => {
  const parts = started(fake);
  const save = { player: { wallet: { crystals: 100 }, settings: { analytics: true } } };
  const snapshot = vi.fn(() => ({ player: structuredClone(save.player), session: {} }));
  const ctx = {
    global: {},
    config: parts.scope.config,
    state: parts.state,
    log: fakeLog(),
    env: { get: () => undefined },
    has: () => true,
    require: () => ({ store: { snapshot } }),
    emit: vi.fn()
  } as unknown as GameContext;
  return { hooks: createHooks(ctx), ...parts, save, snapshot };
};

describe("cleanup of the collector", () => {
  // K1.1. Bug: the session note is rewritten every 10 seconds, a storage write nobody reads.
  it("no storage write happens between two edges 10 s apart", () => {
    const fake = fakeSeams();
    const { hooks } = hooksOf(fake);
    const set = vi.spyOn(fake.seams.storage, "set");
    for (let edge = 0; edge < 2; edge += 1) {
      fake.clock.ticks += 10_001;
      hooks["flow:edge"](edgeOf([{ op: "replace", path: ["tutorial"], value: 1 }]));
    }
    expect(set).not.toHaveBeenCalled();
  });

  // K1.4, K1.5. Bug: fields that are always empty, and an fps sent twice, come back on session.end.
  it("session.end carries no peakMb, reason or fps; perf.summary carries the fps", () => {
    const { kit, state } = started();
    kit.perf.frame({ delta: 16 });
    kit.perf.frame({ delta: 16 });
    kit.sessions.end("ok");

    const records = JSON.parse(state.transport.queue.at(-1)?.body ?? "{}")
      .records as PacketRecord[];
    const end = records.find(record => record.name === "session.end");
    expect(end?.a).toEqual({ status: "ok", seconds: 0 });
    const summary = records.find(record => record.name === "perf.summary");
    expect(summary?.a.fps).toBeGreaterThan(0);
  });

  // K1.8. Bug: an edge that changed nothing in the save still reads it and compares every path,
  // or the next real change is lost after one.
  it("an edge with empty document patches reads nothing and records nothing; the next change is recorded", () => {
    const { hooks, state, save, snapshot } = hooksOf();
    hooks["model:committed"]({ cause: "restore" } as never);
    const before = snapshot.mock.calls.length;
    const recorded = state.records.buffer.length;

    hooks["flow:edge"](edgeOf([]));
    expect(snapshot.mock.calls.length).toBe(before);
    expect(state.records.buffer).toHaveLength(recorded);

    save.player.wallet.crystals = 75;
    hooks["flow:edge"](edgeOf([{ op: "replace", path: ["wallet", "crystals"], value: 75 }]));
    expect(state.records.buffer.at(-1)).toMatchObject({
      name: "economy.spend",
      a: { currency: "crystals", sum: 25, balance: 75, where: "shop.deal" }
    });
  });

  // K1.8. Bug: every debug and info line of the game goes through the guard's wrapper.
  it("the log sink checks the level before the guard: an info line never enters it", () => {
    const { scope, kit } = started();
    const guarded = vi.fn();
    vi.spyOn(kit.guard, "wrap").mockReturnValue(guarded);
    const sink = createLogSink(scope, kit);

    sink.write({ level: "info", event: "save.loaded", ts: 1 });
    sink.write({ level: "debug", event: "frame", ts: 2 });
    expect(guarded).not.toHaveBeenCalled();

    const warning = { level: "warn" as const, event: "save.failed", data: { code: 5 }, ts: 3 };
    sink.write(warning);
    expect(guarded).toHaveBeenCalledWith(warning);
  });
});

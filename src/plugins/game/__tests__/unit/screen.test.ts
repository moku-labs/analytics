/* oxlint-disable unicorn/no-null -- `null` is the payload of a flow edge under test */
import { describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { createHooks } from "../../lifecycle";
import type { GameContext, GameHooks } from "../../types";
import { fakeLog, fakeSeams, started } from "../fixtures/scope";

/**
 * A flow edge that changed nothing in the save, ending on `next`.
 *
 * @param next - The screen the edge ends on.
 * @returns The edge.
 */
const edgeTo = (next: string) =>
  ({
    node: "shop",
    outcome: "buyDeal",
    next,
    payload: null,
    patches: { doc: [], session: [] }
  }) as unknown as Parameters<GameHooks["flow:edge"]>[0];

/**
 * The hooks over a started collector.
 *
 * @returns The hooks, the kit and the state.
 */
const hooksOf = () => {
  const parts = started(fakeSeams());
  const ctx = {
    global: {},
    config: parts.scope.config,
    state: parts.state,
    log: fakeLog(),
    env: { get: () => undefined },
    has: () => true,
    require: () => ({ store: { snapshot: vi.fn(() => ({ player: {}, session: {} })) } }),
    emit: vi.fn()
  } as unknown as GameContext;
  const player = parts.state.sessions.session?.player ?? "";
  return { hooks: createHooks(ctx), ...parts, player };
};

/**
 * The records the session end packed into the queue.
 *
 * @param state - The collector state.
 * @returns The records of the last packet.
 */
const packedRecords = (state: ReturnType<typeof hooksOf>["state"]): PacketRecord[] =>
  (JSON.parse(state.transport.queue.at(-1)?.body ?? "{}") as { records?: PacketRecord[] })
    .records ?? [];

describe("screen: the player's id never rides on a screen", () => {
  // The privacy rule: catches a flow path with the player's id (`profile/<id>`) kept as the screen
  // and sent on `session.end`, `perf.slow-screen` and in the error record, where only errors were
  // checked. A normal path still rides along on all three.
  it("a flow path that holds the id leaves session.end, the perf records and the error without a screen", () => {
    const { hooks, kit, state, player } = hooksOf();
    expect(player).not.toBe("");

    hooks["flow:edge"](edgeTo(`profile/${player}`));
    expect(state.core.screen).toBe("");
    kit.perf.frame({ delta: 40 });
    kit.perf.frame({ delta: 40 });
    kit.errors.record("error.flow", new Error("on the profile"), true);
    kit.sessions.end("ok");

    const records = packedRecords(state);
    const carrying = records.filter(({ a }) => "screen" in a);
    expect(carrying).toEqual([]);
    const names = records.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(["error.flow", "perf.summary", "session.end"]));
    // No screen means no per-screen count: a slow screen without its screen is no information.
    expect(names).not.toContain("perf.slow-screen");
    expect(JSON.stringify(records)).not.toContain(player);
  });

  // The same path through `flow:rest`, the second hook that stores a screen.
  it("flow:rest with a path that holds the id stores no screen", () => {
    const { hooks, state, player } = hooksOf();
    hooks["flow:rest"]({ path: `profile/${player}` } as never);
    expect(state.core.screen).toBe("");
  });

  // Catches the filter taking every screen: a normal path is stored, reaches the perf summary as
  // the slow screen and ends the session.
  it("a normal path rides along on session.end and perf.slow-screen", () => {
    const { hooks, kit, state } = hooksOf();
    hooks["flow:edge"](edgeTo("board/4"));
    expect(state.core.screen).toBe("board/4");
    kit.perf.frame({ delta: 40 });
    kit.sessions.end("ok");

    const records = packedRecords(state);
    expect(records.find(({ name }) => name === "perf.slow-screen")?.a).toMatchObject({
      screen: "board/4"
    });
    expect(records.find(({ name }) => name === "session.end")?.a).toMatchObject({
      screen: "board/4"
    });
  });

  // Catches an empty id (identity not made yet) read as contained in every path: no screen would
  // ever be stored.
  it("an empty id filters no screen", () => {
    const { hooks, state } = hooksOf();
    if (state.sessions.session) state.sessions.session.player = "";
    state.identity.player = "";
    hooks["flow:edge"](edgeTo("board/4"));
    expect(state.core.screen).toBe("board/4");
  });
});

/* oxlint-disable unicorn/no-null -- `null` is a wire value of the packet and the context under test (an absent device, no frame counted, a flow input) */
import type { LogApi, LogEntry } from "@moku-labs/common/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { checkPacket, defaultSwitches, defineSchema } from "../../../../protocol";
import { createKit } from "../../kit";
import type { Config, GameContext, Scope } from "../../types";
import { type Fake, fakeLog, fakeSeams, noon, schema, started } from "../fixtures/scope";

/** A ui node as the engine gives it, with the text, value, local state, style and rect it holds. */
type UiNode = {
  key: string | undefined;
  type: string;
  rect: { x: number; y: number; w: number; h: number };
  style: Record<string, unknown>;
  state: Record<string, boolean>;
  content?: string;
  value?: string;
  local?: Record<string, unknown>;
  children: UiNode[];
};

/**
 * The state flags of a ui node, each true or false.
 *
 * @param on - The flags that are true.
 * @returns The flags.
 */
const flags = (on: string[] = []) =>
  Object.fromEntries(
    ["pressed", "hover", "focus", "disabled", "active", "selected", "covered"].map(flag => [
      flag,
      on.includes(flag)
    ])
  );

/**
 * A ui node with everything the engine puts on it.
 *
 * @param type - The tag.
 * @param children - The children.
 * @param key - The key.
 * @returns The node.
 */
const uiNode = (type: string, children: UiNode[] = [], key?: string): UiNode => ({
  key,
  type,
  rect: { x: 1, y: 2, w: 3, h: 4 },
  style: { color: 0xff_ff_ff },
  state: flags(type === "button" ? ["pressed"] : []),
  content: "Привет, Анна",
  value: "my secret note",
  local: { draft: "typed by a person" },
  children
});

/** A ui tree six levels deep: column > row > panel > list > button > text. */
const deepTree = (): UiNode =>
  uiNode("column", [
    uiNode("row", [
      uiNode("panel", [uiNode("list", [uiNode("button", [uiNode("text")], "claim")])])
    ])
  ]);

/** Fifteen journal entries, the payload of each holding a code the game excludes. */
const journal = Array.from({ length: 15 }, (_, index) => ({
  index,
  path: `node${index}`,
  outcome: "next",
  payload: { code: `C-${index}`, step: index },
  next: `node${index + 1}`,
  now: noon,
  hash: "h"
}));

/** The plugins of a full host and what each answers. */
type Engine = {
  flow: { state: () => unknown; history: () => readonly unknown[] };
  model: { store: { snapshot: () => unknown } };
  scenes: { current: () => string | undefined };
  ui: { tree: () => UiNode };
  renderer: { stats: () => Record<string, number> };
  time: { rate: () => Record<string, unknown> };
};

/**
 * The player document of a save that holds nothing to hide.
 *
 * @returns The document.
 */
const savedPlayer = () => ({ wallet: { crystals: 75 } });

/**
 * The engine of a full host, every reader a spy.
 *
 * @param player - The player document of the save.
 * @returns The plugins.
 */
const engineOf = (player: unknown = savedPlayer()): Engine => ({
  flow: {
    state: vi.fn(() => ({
      running: true,
      path: "board/merge",
      stack: [
        { flow: "main", node: "board", input: null },
        { flow: "board", node: "merge", input: { cell: 3 } }
      ],
      pending: { fx: "save" },
      mode: "live"
    })),
    history: vi.fn(() => journal)
  },
  model: {
    store: {
      snapshot: vi.fn(() => ({ player, session: { sheet: { secret: 1 }, turn: 2 }, rng: 7 }))
    }
  },
  scenes: { current: vi.fn(() => "board") },
  ui: { tree: vi.fn(deepTree) },
  renderer: {
    stats: vi.fn(() => ({
      fps: 58,
      drawn: 58,
      frameMs: 9.2,
      textureMb: 412,
      views: 180,
      textures: 3
    }))
  },
  time: {
    rate: vi.fn(() => ({
      fps: 60,
      mode: "auto",
      reason: "missed",
      displayHz: 120,
      thermal: "none",
      ladder: [120, 60],
      asked: null
    }))
  }
});

/**
 * A host over an engine: `has` and `require` by plugin name, a log whose trace is `entries`.
 *
 * @param engine - The plugins; one left out is not in the app.
 * @param entries - The log trace.
 * @returns The host and its log.
 */
const hostOf = (engine: Partial<Engine>, entries: LogEntry[] = []) => {
  const log: LogApi = fakeLog();
  vi.mocked(log.trace).mockReturnValue(Object.freeze([...entries]) as never);
  const has = vi.fn((name: string) => Object.hasOwn(engine, name));
  const require = vi.fn((plugin: { name: string }) => {
    const api = (engine as Record<string, unknown>)[plugin.name];
    if (api === undefined) throw new Error(`no ${plugin.name}`);
    return api;
  });
  const host = { has, require, log, emit: vi.fn() } as unknown as GameContext;
  return { host, has, require, log };
};

/**
 * A started collector whose scope has the host.
 *
 * @param engine - The plugins of the host.
 * @param patch - Config members to change.
 * @param entries - The log trace.
 * @returns The kit, the state, the host spies and the fake seams.
 */
const withHost = (
  engine: Partial<Engine>,
  patch: Partial<Config> = {},
  entries: LogEntry[] = [],
  fake: Fake = fakeSeams()
) => {
  const parts = started(fake, patch);
  const host = hostOf(engine, entries);
  const scope: Scope = { ...parts.scope, host: host.host };
  return { ...parts, ...host, scope, kit: createKit(scope) };
};

/** The context of the last error record of the buffer. */
const lastContext = (buffer: readonly PacketRecord[]) =>
  buffer.findLast(record => record.name.startsWith("error."))?.a.context as
    | Record<string, unknown>
    | undefined;

/** Every key and string anywhere in a value, for the privacy checks. */
const textsOf = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...textsOf(inner)]);
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("context", () => {
  // Bug: one part of the state is missing from a full app, or the record is not one the server
  // takes.
  it("a full host gives every part, and the record passes the server's check", () => {
    const { kit, state } = withHost(engineOf());
    kit.errors.record("error.exception", new TypeError("x"), false);

    const context = lastContext(state.records.buffer);
    expect(Object.keys(context ?? {}).toSorted()).toEqual(
      ["flow", "inputs", "logs", "perf", "player", "screen", "session"].toSorted()
    );
    expect(context?.flow).toEqual({
      path: "board/merge",
      mode: "live",
      stack: [
        { flow: "main", node: "board" },
        { flow: "board", node: "merge", input: { cell: 3 } }
      ],
      waiting: { fx: "save" }
    });
    expect(context?.perf).toEqual({
      fps: 58,
      frameMs: 9.2,
      drawn: 58,
      textureMb: 412,
      views: 180,
      slowShare: null,
      rate: { fps: 60, mode: "auto", reason: "missed", displayHz: 120, thermal: "none" },
      ramGb: 4
    });
    expect(context?.player).toEqual({ wallet: { crystals: 75 } });
    expect(context?.session).toEqual({ sheet: { secret: 1 }, turn: 2 });

    const session = state.sessions.session;
    const packet = {
      packet: "p-1",
      schema: "1-0-0",
      sentAfter: 1,
      from: {
        game: "g",
        version: "1",
        build: 1,
        platform: "web",
        os: "",
        device: null,
        ramGb: null,
        locale: "",
        region: ""
      },
      player: { id: session?.player },
      session: { id: session?.id, sample: 1 },
      records: state.records.buffer,
      dropped: 0
    };
    expect(checkPacket(packet, schema, defaultSwitches).verdict).toBe("ok");
  });

  // Bug: one absent plugin loses the whole context, or the record with it.
  it("a headless host names the parts it has not got, and the record is sent", () => {
    const { flow, model, time } = engineOf();
    const { kit, state } = withHost({ flow, model, time });
    kit.errors.record("error.exception", new TypeError("x"), false);

    const context = lastContext(state.records.buffer);
    expect(context?.missing).toEqual(["perf.renderer", "screen"]);
    expect(context?.flow).toBeDefined();
    expect(context?.player).toEqual({ wallet: { crystals: 75 } });
    expect(context).not.toHaveProperty("screen");
  });

  // Bug: a reader that throws takes the whole context with it, or blows the fuse of the game.
  it("a reader that throws leaves its part out, named and not counted", () => {
    const engine = engineOf();
    engine.flow.state = () => {
      throw new Error("flow broke");
    };
    engine.scenes.current = () => {
      throw new Error("scenes broke");
    };
    const { kit, state } = withHost(engine);
    kit.errors.record("error.exception", new TypeError("x"), false);

    const context = lastContext(state.records.buffer);
    expect(context?.missing).toEqual(["flow", "screen.scenes"]);
    expect(context).not.toHaveProperty("flow");
    expect(context?.screen).toHaveProperty("tree");
    expect(context?.inputs).toHaveLength(10);
    expect(state.guard.failures).toBe(0);
  });

  // Hard rule 1: catches a trim that throws into the game, loses the error, or costs a failure at
  // every error of the session.
  it("the trimmer throwing sends the error without a context, counts once, then stays off", () => {
    const save = {
      get wallet(): never {
        throw new Error("a getter of the save throws");
      }
    };
    const engine = engineOf(save);
    const { kit, state } = withHost(engine);
    kit.errors.record("error.exception", new TypeError("first"), false);
    kit.errors.record("error.exception", new TypeError("second"), false);

    const errors = state.records.buffer.filter(record => record.name === "error.exception");
    expect(errors.map(record => record.a.message)).toEqual(["first", "second"]);
    for (const record of errors) expect(record.a).not.toHaveProperty("context");
    expect(state.guard.failures).toBe(1);
    expect(state.errors.contextOff).toBe(true);
    expect(engine.flow.state).toHaveBeenCalledTimes(1);
  });

  // The privacy rule: catches a never-sent key, the player id or an excluded path reaching the
  // server from any part of the context.
  it("never-sent keys, the player id and excluded paths are absent everywhere", () => {
    const fake = fakeSeams();
    const excluding = defineSchema({
      version: "1-0-0",
      log: { "save.failed": { code: "number" } },
      context: {
        exclude: [
          ["session", "sheet"],
          ["inputs", "payload", "code"]
        ]
      }
    });
    const player = idOf22();
    fake.ids.push(player);
    const save = {
      wallet: { crystals: 75 },
      purchaseToken: "tok",
      purchases: ["GPA.1"],
      TransactionId: "t",
      EMAIL: "a@b.c",
      tokens: 3,
      friend: `id ${player}`,
      [`by-${player}`]: 1
    };
    const engine = engineOf(save);
    const entries: LogEntry[] = [
      { level: "warn", event: "save.failed", data: { code: 5, player }, ts: noon }
    ];
    const { kit, state } = withHost(engine, { schema: excluding }, entries, fake);
    expect(state.sessions.session?.player).toBe(player);
    kit.errors.record("error.exception", new TypeError("x"), false);

    const context = lastContext(state.records.buffer);
    const texts = textsOf(context);
    for (const text of texts) {
      expect(text.toLowerCase()).not.toMatch(/token|purchase|transactionid|email/);
      expect(text).not.toContain(player);
    }
    expect(context?.player).toEqual({ wallet: { crystals: 75 } });
    expect(context?.session).toEqual({ turn: 2 });
    const inputs = context?.inputs as { payload: Record<string, unknown> }[];
    for (const input of inputs) expect(Object.keys(input.payload)).toEqual(["step"]);
  });

  // Bug: the wrong inputs are shown: not the last ten, out of order, or not the answer that led
  // into the failing node.
  it("inputs holds the last 10 journal entries in order, the last one the answer before the failure", () => {
    const { kit, state } = withHost(engineOf());
    kit.errors.record("error.exception", new TypeError("x"), false);
    const inputs = lastContext(state.records.buffer)?.inputs as { path: string; next: string }[];
    expect(inputs.map(input => input.path)).toEqual(journal.slice(-10).map(entry => entry.path));
    expect(inputs.at(-1)).toEqual({
      path: "node14",
      outcome: "next",
      payload: { code: "C-14", step: 14 },
      next: "node15"
    });
  });

  // Hard rule 3: catches a context read at every repeat of an error, or an 11th distinct error
  // that costs a read and a record.
  it("only the first occurrence carries a context; the eleventh distinct error is not recorded", () => {
    const engine = engineOf();
    const { kit, state } = withHost(engine);
    const repeat = new TypeError("again");
    kit.errors.record("error.exception", repeat, false);
    kit.errors.record("error.exception", repeat, false);
    for (let index = 0; index < 10; index += 1) {
      kit.errors.record("error.exception", new Error(`distinct ${index}`), false);
    }
    const errors = state.records.buffer.filter(record => record.name.startsWith("error."));
    expect(errors).toHaveLength(10);
    for (const record of errors) expect(record.a).toHaveProperty("context");
    expect(engine.flow.state).toHaveBeenCalledTimes(10);
  });

  // Bug: the log part shows the plugin's own lines, the wrong lines, a wrong time, or data the
  // schema does not allow (what a player typed into a log line).
  it("logs: the last 30 lines but analytics:*, oldest first, t from the start, data only by schema.log", () => {
    const lines: LogEntry[] = Array.from({ length: 40 }, (_, index) => ({
      level: index % 2 === 0 ? "info" : "debug",
      event: `line.${index}`,
      data: { note: "typed" },
      ts: noon + index * 1000
    }));
    const entries: LogEntry[] = [
      ...lines,
      { level: "info", event: "analytics:packet", data: { body: "x" }, ts: noon + 41_000 },
      { level: "warn", event: "save.failed", data: { code: 5, note: "typed" }, ts: noon - 2000 }
    ];
    const { kit, state } = withHost(engineOf(), {}, entries);
    kit.errors.record("error.exception", new TypeError("x"), false);

    const logs = lastContext(state.records.buffer)?.logs as Record<string, unknown>[];
    expect(logs).toHaveLength(30);
    expect(logs.map(line => line.event)).toEqual([
      ...lines.slice(-29).map(line => line.event),
      "save.failed"
    ]);
    expect(logs[0]).toEqual({ level: "debug", event: "line.11", t: 11 });
    expect(logs.at(-1)).toEqual({ level: "warn", event: "save.failed", t: -2, data: { code: 5 } });
  });

  // UI text is not sent: catches the text, a value or local state of the screen reaching the
  // server, and a tree walked past its depth.
  it("screen: the scene and the tree to depth 4, without content, value, local, style or rect", () => {
    const { kit, state } = withHost(engineOf());
    kit.errors.record("error.exception", new TypeError("x"), false);
    const screen = lastContext(state.records.buffer)?.screen as Record<string, unknown>;
    expect(screen).toEqual({
      scene: "board",
      tree: {
        type: "column",
        children: [
          {
            type: "row",
            children: [{ type: "panel", children: [{ type: "list", children: [{ "…": 1 }] }] }]
          }
        ]
      }
    });
    for (const text of textsOf(screen)) {
      expect(["content", "value", "local", "style", "rect"]).not.toContain(text);
      expect(text).not.toMatch(/Анна|secret|typed/);
    }
  });

  // Bug: a flow error does not say which node failed, where the graph went back to and whether it
  // retries.
  it("error.flow: the flow part has failed, rolledBackTo and retry", () => {
    const { kit, state } = withHost(engineOf());
    const event = {
      path: "board/merge",
      error: new RangeError("bad cell"),
      rolledBackTo: "board",
      retry: true
    };
    kit.errors.record("error.flow", event.error, true, event);
    expect(lastContext(state.records.buffer)?.flow).toMatchObject({
      failed: "board/merge",
      rolledBackTo: "board",
      retry: true
    });
  });

  // Bug: the window error path sends its errors without a context.
  it("an error of the page carries a context", () => {
    const page = new EventTarget();
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
    const { kit, state } = withHost(engineOf());
    const off = kit.errors.listen();
    page.dispatchEvent(
      Object.assign(new Event("error"), { error: new TypeError("x is undefined") })
    );
    off();
    const record = state.records.buffer.findLast(entry => entry.name === "error.exception");
    expect(record?.a.context).toHaveProperty("flow");
    expect(record?.a.context).toHaveProperty("player");
  });

  // Bug: an exception the engine caught and logged is sent without the game state at its moment.
  it("a caught exception of the log carries a context", () => {
    const { kit, state } = withHost(engineOf());
    kit.errors.caught("ui:root-failed", new Error("no width"));
    const record = state.records.buffer.findLast(entry => entry.name === "error.exception");
    expect(record?.a.type).toBe("ui:root-failed");
    expect(record?.a.context).toHaveProperty("flow");
    expect(record?.a.context).toHaveProperty("player");
  });

  // Bug: a game that switched the context off still has its engine read, or sends one.
  it("enabled: false sends the error with no context and reads nothing from the engine", () => {
    const { kit, state, has, require, log } = withHost(engineOf(), { context: { enabled: false } });
    kit.errors.record("error.exception", new TypeError("x"), false);
    const record = state.records.buffer.findLast(entry => entry.name === "error.exception");
    expect(record).toBeDefined();
    expect(record?.a).not.toHaveProperty("context");
    expect(has).not.toHaveBeenCalled();
    expect(require).not.toHaveBeenCalled();
    expect(log.trace).not.toHaveBeenCalled();
  });

  // Hard rule 3: catches a context built (the flow, the ui tree, the whole save, the log) for an
  // error that the records door then refuses: a session left out by sampling, or the error family
  // switched off by the server.
  it("a session that is not kept, or control.off: [error], reads nothing from the engine", () => {
    const refusals: [string, (state: ReturnType<typeof withHost>["state"]) => void][] = [
      [
        "not kept",
        state => {
          if (state.sessions.session !== undefined) state.sessions.session.kept = false;
        }
      ],
      [
        "off",
        state => {
          state.transport.control.off = ["error"];
        }
      ]
    ];
    for (const [label, refuse] of refusals) {
      const engine = engineOf();
      const { kit, state, has, require, log } = withHost(engine);
      refuse(state);
      kit.errors.record("error.exception", new TypeError("x"), false);
      expect(state.records.buffer.filter(entry => entry.name.startsWith("error."))).toEqual([]);
      expect(has, label).not.toHaveBeenCalled();
      expect(require, label).not.toHaveBeenCalled();
      expect(log.trace, label).not.toHaveBeenCalled();
      expect(engine.flow.state, label).not.toHaveBeenCalled();
      expect(state.errors.contextOff, label).toBe(false);
    }
  });

  // Bug: a bound of the config does not take effect, so a game cannot make its context smaller.
  it("each bound of the config changes its part", () => {
    const deep = {
      a: { b: { c: { d: 1 } } },
      list: Array.from({ length: 50 }, () => 0),
      note: "n".repeat(50)
    };
    const logLines: LogEntry[] = Array.from({ length: 5 }, (_, index) => ({
      level: "info",
      event: `line.${index}`,
      ts: noon
    }));
    const engine = engineOf(deep);
    const read = (bounds: NonNullable<Config["context"]>) => {
      const parts = withHost(engine, { context: bounds }, logLines);
      parts.kit.errors.record("error.exception", new TypeError("x"), false);
      return lastContext(parts.state.records.buffer) ?? {};
    };

    expect(read({ inputs: 3 }).inputs).toHaveLength(3);
    expect(read({ inputs: 0 })).not.toHaveProperty("inputs");
    expect(read({ logs: 2 }).logs).toHaveLength(2);
    expect(read({ logs: 0 })).not.toHaveProperty("logs");
    expect((read({ text: 10 }).player as { note: string }).note).toBe(`${"n".repeat(9)}…`);
    expect(read({ depth: 2 }).player).toMatchObject({ a: { b: { "…": 1 } } });
    const few = read({ nodes: 30 });
    expect(JSON.stringify(few)).toContain('"…"');
    expect(few.session).toEqual({ "…": 1 });
    const small = read({ bytes: 900 });
    expect(JSON.stringify(small).length).toBeLessThanOrEqual(900);
    expect(small.cut).toBeDefined();
    const flat = read({ uiDepth: 1 });
    expect((flat.screen as { tree: unknown }).tree).toEqual({
      type: "column",
      children: [{ "…": 1 }]
    });
    const treeCalls = vi.mocked(engine.ui.tree).mock.calls.length;
    expect(read({ uiDepth: 0 }).screen).toEqual({ scene: "board" });
    expect(vi.mocked(engine.ui.tree).mock.calls.length).toBe(treeCalls);
  });

  // Hard rule 3: catches an error lost for its context when ten big contexts are made before the
  // first rest and packed together.
  it("10 errors with full contexts before the first rest pack into packets none of which is dropped", () => {
    const save = {
      album: Array.from({ length: 300 }, (_, index) => ({ id: index, name: "card".repeat(10) }))
    };
    const { kit, state } = withHost(engineOf(save));
    for (let index = 0; index < 10; index += 1) {
      kit.errors.record("error.exception", new Error(`distinct ${index}`), false);
    }
    const contexts = state.records.buffer.map(record => record.a.context).filter(Boolean);
    expect(contexts).toHaveLength(10);
    expect(JSON.stringify(contexts).length).toBeGreaterThan(48_000);
    const dropped = state.core.dropped;

    kit.transport.pack();
    const packets = state.transport.queue.map(
      entry => JSON.parse(entry.body) as { records: PacketRecord[] }
    );
    const errors = packets
      .flatMap(packet => packet.records)
      .filter(record => record.name.startsWith("error."));
    expect(errors).toHaveLength(10);
    expect(state.core.dropped).toBe(dropped);
    for (const entry of state.transport.queue) expect(entry.bytes).toBeLessThanOrEqual(48_000);
  });
});

/**
 * A player id of 22 characters that no other text of the test contains.
 *
 * @returns The id.
 */
function idOf22(): string {
  return "Zq9WvX3kTn7LmB2cR8yHfD";
}

/**
 * @file game plugin — `context`: the game state the first occurrence of an error carries. Every
 * part is read at that moment from what the engine already keeps (`flow.state()`,
 * `flow.history()`, `model.store.snapshot()`, `scenes.current()`, `ui.tree()`, `renderer.stats()`,
 * `time.rate()`, `ctx.log.trace()`) and the plugin's own frame counts; nothing is added per frame,
 * per edge or per log line. A part whose plugin is absent, or whose read throws, is left out and
 * named in `missing`. The parts are then trimmed by `trimContext` with the config's bounds, the
 * player id and the schema's exclude paths.
 */
import type { LogEntry } from "@moku-labs/common/browser";
import {
  flowPlugin,
  modelPlugin,
  rendererPlugin,
  scenesPlugin,
  timePlugin,
  uiPlugin
} from "@moku-labs/game";
import type { FieldValue } from "../../../protocol";
import { limits } from "../../../protocol";
import type {
  ContextLog,
  ContextMarker,
  ContextPerf,
  ContextRate,
  ContextScreen,
  ContextScreenNode
} from "../../../protocol/context";
import { trimContext } from "../../../protocol/context";
import { secondMs } from "../calendar";
import type { ContextApi, RecordsApi } from "../modules";
import { ownLogPrefix, unknownLogName } from "../prefix";
import { isObject } from "../store";
import type { GameContext, Scope } from "../types";

/** A frame of the flow stack as read: the top frame also has its input, any value of the game. */
type FlowFrame = { flow: string; node: string; input?: unknown };

/** The `flow` part as read, before the trim: the inputs are whatever the game holds. */
type FlowPart = {
  path: string;
  mode: string;
  stack: FlowFrame[];
  waiting: { fx?: string; gate?: string[] };
  failed?: string;
  rolledBackTo?: string | undefined;
  retry?: boolean | undefined;
};

/** One entry of the `inputs` part as read: the payload is whatever the game answered. */
type InputLine = { path: string; outcome: string; payload: unknown; next: string };

/** The readings of the renderer, in the `perf` part. */
type Readings = Pick<ContextPerf, "fps" | "frameMs" | "drawn" | "textureMb" | "views">;

/** The parts as read, before the trim, and what could not be read. */
type Draft = {
  flow?: FlowPart;
  inputs?: InputLine[];
  perf?: ContextPerf;
  screen?: ContextScreen;
  logs?: ContextLog[];
  player?: unknown;
  session?: unknown;
  missing: string[];
};

/** The flow event of an `error.flow`. */
type FlowEvent = Parameters<ContextApi["build"]>[0];

/** The part of a ui node the screen outline reads: never its text, value, local state or rect. */
type UiOutline = {
  readonly key: string | undefined;
  readonly type: string;
  readonly state: Readonly<Record<string, boolean>>;
  readonly children: readonly UiOutline[];
};

/**
 * A share rounded to four places.
 *
 * @param part - The part.
 * @param whole - The whole, above zero.
 * @returns The share.
 */
const share = (part: number, whole: number): number => Math.round((part / whole) * 10_000) / 10_000;

/**
 * The `flow` part: the position, the mode, the stack (the top frame with its input), what the
 * graph waits for, and for an `error.flow` the failed node, the rollback and the retry.
 *
 * @param host - The plugin context.
 * @param event - The `flow:error` event, for an `error.flow`.
 * @returns The part.
 */
function flowOf(host: GameContext, event: FlowEvent): FlowPart {
  const flow = host.require(flowPlugin).state();

  // The stack, outermost first; only the top frame carries its input.
  const top = flow.stack.length - 1;
  const stack: FlowFrame[] = flow.stack.map((frame, index) =>
    index === top
      ? { flow: frame.flow, node: frame.node, input: frame.input }
      : { flow: frame.flow, node: frame.node }
  );

  // What the graph waits for: an effect, the answers of a gate, or nothing.
  const { fx, gate } = flow.pending;
  const waiting: FlowPart["waiting"] = {
    ...(fx === undefined ? {} : { fx }),
    ...(gate === undefined ? {} : { gate: [...gate] })
  };

  // An `error.flow` adds the node that failed, where the graph went back to and the retry.
  const part: FlowPart = { path: flow.path, mode: flow.mode, stack, waiting };
  if (event === undefined) return part;
  return { ...part, failed: event.path, rolledBackTo: event.rolledBackTo, retry: event.retry };
}

/**
 * The `inputs` part: the last journal entries, oldest first, each its answer and where it led.
 *
 * @param host - The plugin context.
 * @param count - The entries to keep.
 * @returns The part.
 */
function inputsOf(host: GameContext, count: number): InputLine[] {
  return host
    .require(flowPlugin)
    .history()
    .slice(-count)
    .map(entry => ({
      path: entry.path,
      outcome: entry.outcome,
      payload: entry.payload,
      next: entry.next
    }));
}

/**
 * The outline of a ui tree: each node's key, tag, the names of its true state flags and its
 * children, to `depth` levels and at most `nodes` nodes; a cut leaves a marker counting the
 * children. Text content, values, local state, styles and rects are never read.
 *
 * @param root - The tree.
 * @param depth - The levels to keep, at least 1.
 * @param nodes - The nodes to keep.
 * @returns The outline.
 */
function outlineOf(root: UiOutline, depth: number, nodes: number): ContextScreenNode {
  let left = nodes;
  const nodeOf = (node: UiOutline, level: number): ContextScreenNode => {
    left -= 1;

    // The tag, the key when it has one, and the names of the state flags that are true.
    const out: ContextScreenNode = { type: node.type };
    if (typeof node.key === "string") out.key = node.key;
    const flags = Object.keys(node.state).filter(flag => node.state[flag] === true);
    if (flags.length > 0) out.state = flags;

    // A leaf is done; at the depth bound one marker counts the children.
    const children = node.children;
    if (children.length === 0) return out;
    if (level >= depth) {
      out.children = [{ "…": children.length }];
      return out;
    }

    // The children in order, until the nodes run out: then one marker counts the rest.
    const kept: (ContextScreenNode | ContextMarker)[] = [];
    for (const [index, child] of children.entries()) {
      if (left <= 0) {
        kept.push({ "…": children.length - index });
        break;
      }
      kept.push(nodeOf(child, level + 1));
    }
    out.children = kept;
    return out;
  };
  return nodeOf(root, 1);
}

/**
 * Reads one part into the draft: an absent plugin or a throw names it in `missing`.
 *
 * @param draft - The draft.
 * @param name - The part or the source, as `missing` names it.
 * @param isThere - Whether its plugin is in the app.
 * @param read - The read.
 */
function take(draft: Draft, name: string, isThere: boolean, read: () => void): void {
  if (!isThere) {
    draft.missing.push(name);
    return;
  }
  try {
    read();
  } catch {
    draft.missing.push(name);
  }
}

/**
 * Whether a log line is the analytics' own: `analytics:*` never goes into a context.
 *
 * @param entry - The log entry.
 * @returns Whether the plugin wrote it.
 */
function isOwnLine(entry: LogEntry): boolean {
  return entry.event.startsWith(ownLogPrefix);
}

/**
 * Whether a value is a plain field of a log entry's data: text, a number, a boolean or `null`.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
function isField(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/**
 * The plain fields of a log entry's data: a nested object or a list is left out, as no field of
 * `schema.log` holds one. The records module then keeps the fields the schema allows.
 *
 * @param data - The data of the entry.
 * @returns Its plain fields.
 */
function fieldsIn(data: Record<string, unknown>): { [field: string]: FieldValue } {
  return Object.fromEntries(
    Object.entries(data).filter((entry): entry is [string, FieldValue] => isField(entry[1]))
  );
}

/**
 * Builds the context module.
 *
 * @param scope - The module scope.
 * @param records - The records module, which cleans the data of a log entry as the log sink does.
 * @returns The context module.
 */
export function createContextApi(scope: Scope, records: RecordsApi): ContextApi {
  const { state, config, seams } = scope;
  const bounds = scope.context;

  const perfOf = (host: GameContext, draft: Draft): ContextPerf => {
    // The renderer's readings, when it is in the app.
    const found: { readings: Readings; rate?: ContextRate } = { readings: {} };
    take(draft, "perf.renderer", host.has(rendererPlugin.name), () => {
      const { fps, frameMs, drawn, textureMb, views } = host.require(rendererPlugin).stats();
      found.readings = { fps, frameMs, drawn, textureMb, views };
    });

    // The share of slow frames since the last summary.
    const { frames, slow } = state.perf.perf;
    // oxlint-disable-next-line unicorn/no-null -- `slowShare` is null without a frame
    const slowShare = frames > 0 ? share(slow, frames) : null;

    // The loop's rate, when the time plugin is in the app.
    take(draft, "perf.time", host.has(timePlugin.name), () => {
      const { fps, mode, reason, displayHz, thermal } = host.require(timePlugin).rate();
      found.rate = { fps, mode, reason, displayHz, thermal };
    });

    // The memory of the `from` block once a packet was made this start, else the device's word.
    const from = state.transport.from;
    const ramGb = from === undefined ? seams.device().ramGb : from.ramGb;
    const rate = found.rate === undefined ? {} : { rate: found.rate };
    return { ...found.readings, slowShare, ...rate, ramGb };
  };

  const screenOf = (host: GameContext, draft: Draft): ContextScreen | undefined => {
    // The scene needs the scenes plugin, the tree the ui plugin and a depth above 0.
    const hasScenes = host.has(scenesPlugin.name);
    const hasUiPlugin = host.has(uiPlugin.name);
    const isUiOn = hasUiPlugin && bounds.uiDepth > 0;
    if (!hasScenes && !isUiOn) {
      // `uiDepth: 0` leaves the tree out: only an absent plugin is missing.
      draft.missing.push(hasUiPlugin ? "screen.scenes" : "screen");
      return undefined;
    }

    // The current scene, when there is one.
    const screen: ContextScreen = {};
    take(draft, "screen.scenes", hasScenes, () => {
      const scene = host.require(scenesPlugin).current();
      if (scene !== undefined) screen.scene = scene;
    });

    // The ui tree as an outline, to the depth and the nodes of the bounds.
    if (bounds.uiDepth > 0) {
      take(draft, "screen.ui", isUiOn, () => {
        const tree: UiOutline = host.require(uiPlugin).tree();
        screen.tree = outlineOf(tree, bounds.uiDepth, bounds.nodes);
      });
    }
    return screen;
  };

  const logOf = (entry: LogEntry, startedAt: number): ContextLog => {
    // The level, the event and the seconds from the session start, negative before it.
    const line: ContextLog = {
      level: entry.level,
      event: entry.event,
      t: Math.round(entry.ts - startedAt) / secondMs
    };

    // The data only when the schema lists the event, with the fields it allows.
    const name = `log.${entry.event}`;
    if (name === unknownLogName || !isObject(entry.data)) return line;
    const data = records.fieldsOf(name, fieldsIn(entry.data));
    if (data !== undefined && Object.keys(data).length > 0) line.data = data;
    return line;
  };

  const logsOf = (host: GameContext): ContextLog[] => {
    const startedAt = state.sessions.session?.startedAt ?? seams.now();
    const lines = host.log.trace().filter(entry => !isOwnLine(entry));
    return lines.slice(-bounds.logs).map(entry => logOf(entry, startedAt));
  };

  const build: ContextApi["build"] = flowEvent => {
    // No context without consent to it or a host to read from: nothing is read.
    const host = scope.host;
    // oxlint-disable-next-line unicorn/no-useless-undefined -- no context is built without consent or a host
    if (!bounds.enabled || host === undefined) return undefined;

    // The flow and its journal, when the flow plugin is in the app.
    const draft: Draft = { missing: [] };
    const hasFlow = host.has(flowPlugin.name);
    take(draft, "flow", hasFlow, () => {
      draft.flow = flowOf(host, flowEvent);
    });
    if (bounds.inputs > 0) {
      take(draft, "inputs", hasFlow, () => {
        draft.inputs = inputsOf(host, bounds.inputs);
      });
    }

    // The readings, the screen and the last log lines.
    take(draft, "perf", true, () => {
      draft.perf = perfOf(host, draft);
    });
    take(draft, "screen", true, () => {
      const screen = screenOf(host, draft);
      if (screen !== undefined) draft.screen = screen;
    });
    if (bounds.logs > 0) {
      take(draft, "logs", true, () => {
        draft.logs = logsOf(host);
      });
    }

    // The save's two documents; no model means neither.
    take(draft, "player", host.has(modelPlugin.name), () => {
      const snapshot = host.require(modelPlugin).store.snapshot();
      draft.player = snapshot.player;
      draft.session = snapshot.session;
    });
    if (draft.missing.includes("player")) draft.missing.push("session");

    // Trim it all with the bounds, the player id and the schema's exclude paths.
    return trimContext(draft, {
      bytes: bounds.bytes,
      nodes: bounds.nodes,
      text: bounds.text,
      depth: bounds.depth,
      flowBytes: limits.context.flowBytes,
      player: state.sessions.session?.player ?? state.identity.player ?? "",
      exclude: config.schema.context?.exclude ?? []
    });
  };

  return { build };
}

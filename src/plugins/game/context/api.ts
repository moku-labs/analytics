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
import type { ContextPart } from "../../../protocol/context";
import { trimContext } from "../../../protocol/context";
import type { ContextApi, RecordsApi } from "../modules";
import { isObject } from "../store";
import type { GameContext, Scope } from "../types";

/** The parts as read, before the trim, and what could not be read. */
type Draft = { [Part in ContextPart]?: unknown } & { missing: string[] };

/** The flow event of an `error.flow`. */
type FlowEvent = Parameters<ContextApi["build"]>[0];

/** The part of a ui node the screen outline reads: never its text, value, local state or rect. */
type UiOutline = {
  readonly key: string | undefined;
  readonly type: string;
  readonly state: Readonly<Record<string, boolean>>;
  readonly children: readonly UiOutline[];
};

/** One node of the screen outline. */
type OutlineNode = {
  key?: string;
  type: string;
  state?: string[];
  children?: (OutlineNode | { "…": number })[];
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
function flowOf(host: GameContext, event: FlowEvent): Record<string, unknown> {
  const flow = host.require(flowPlugin).state();
  const top = flow.stack.length - 1;
  const stack = flow.stack.map((frame, index) =>
    index === top
      ? { flow: frame.flow, node: frame.node, input: frame.input }
      : { flow: frame.flow, node: frame.node }
  );
  const { fx, gate } = flow.pending;
  const waiting = {
    ...(fx === undefined ? {} : { fx }),
    ...(gate === undefined ? {} : { gate: [...gate] })
  };
  const part: Record<string, unknown> = { path: flow.path, mode: flow.mode, stack, waiting };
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
function inputsOf(host: GameContext, count: number): Record<string, unknown>[] {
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
function outlineOf(root: UiOutline, depth: number, nodes: number): OutlineNode {
  let left = nodes;
  const nodeOf = (node: UiOutline, level: number): OutlineNode => {
    left -= 1;
    const out: OutlineNode = { type: node.type };
    if (typeof node.key === "string") out.key = node.key;
    const flags = Object.keys(node.state).filter(flag => node.state[flag] === true);
    if (flags.length > 0) out.state = flags;
    const children = node.children;
    if (children.length === 0) return out;
    if (level >= depth) {
      out.children = [{ "…": children.length }];
      return out;
    }
    const kept: (OutlineNode | { "…": number })[] = [];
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
  return entry.event.startsWith("analytics:");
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

  const perfOf = (host: GameContext, draft: Draft): Record<string, unknown> => {
    const perf: Record<string, unknown> = {};
    take(draft, "perf.renderer", host.has(rendererPlugin.name), () => {
      const { fps, frameMs, drawn, textureMb, views } = host.require(rendererPlugin).stats();
      Object.assign(perf, { fps, frameMs, drawn, textureMb, views });
    });
    const { frames, slow } = state.perf.perf;
    // oxlint-disable-next-line unicorn/no-null -- `slowShare` is null without a frame
    perf.slowShare = frames > 0 ? share(slow, frames) : null;
    take(draft, "perf.time", host.has(timePlugin.name), () => {
      const { fps, mode, reason, displayHz, thermal } = host.require(timePlugin).rate();
      perf.rate = { fps, mode, reason, displayHz, thermal };
    });
    // The memory of the `from` block once a packet was made this start, else the device's word.
    const from = state.transport.from;
    perf.ramGb = from === undefined ? seams.device().ramGb : from.ramGb;
    return perf;
  };

  const screenOf = (host: GameContext, draft: Draft): Record<string, unknown> | undefined => {
    const hasScenes = host.has(scenesPlugin.name);
    const hasUiPlugin = host.has(uiPlugin.name);
    const hasUi = hasUiPlugin && bounds.uiDepth > 0;
    if (!hasScenes && !hasUi) {
      // `uiDepth: 0` leaves the tree out: only an absent plugin is missing.
      draft.missing.push(hasUiPlugin ? "screen.scenes" : "screen");
      return undefined;
    }
    const screen: Record<string, unknown> = {};
    take(draft, "screen.scenes", hasScenes, () => {
      const scene = host.require(scenesPlugin).current();
      if (scene !== undefined) screen.scene = scene;
    });
    if (bounds.uiDepth > 0) {
      take(draft, "screen.ui", hasUi, () => {
        const tree: UiOutline = host.require(uiPlugin).tree();
        screen.tree = outlineOf(tree, bounds.uiDepth, bounds.nodes);
      });
    }
    return screen;
  };

  const logOf = (entry: LogEntry, startedAt: number): Record<string, unknown> => {
    const line: Record<string, unknown> = {
      level: entry.level,
      event: entry.event,
      t: Math.round(entry.ts - startedAt) / 1000
    };
    const name = `log.${entry.event}`;
    if (name === "log.unknown" || !isObject(entry.data)) return line;
    const data = records.fieldsOf(name, entry.data as { [field: string]: FieldValue });
    if (data !== undefined && Object.keys(data).length > 0) line.data = data;
    return line;
  };

  const logsOf = (host: GameContext): Record<string, unknown>[] => {
    const startedAt = state.sessions.session?.startedAt ?? seams.now();
    const lines = host.log.trace().filter(entry => !isOwnLine(entry));
    return lines.slice(-bounds.logs).map(entry => logOf(entry, startedAt));
  };

  const build: ContextApi["build"] = flowEvent => {
    const host = scope.host;
    // oxlint-disable-next-line unicorn/no-useless-undefined -- no context is built without consent or a host
    if (!bounds.enabled || host === undefined) return undefined;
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
    take(draft, "player", host.has(modelPlugin.name), () => {
      const snapshot = host.require(modelPlugin).store.snapshot();
      draft.player = snapshot.player;
      draft.session = snapshot.session;
    });
    if (draft.missing.includes("player")) draft.missing.push("session");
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

/**
 * @file The error context: the game state the phone sends with the first occurrence of an error.
 * `trimContext` is the phone's bounded walk (never stringify-then-cut), `checkContext` the server's
 * re-check of what a packet carries, and `utf8Length` the byte count both use and the game's queue
 * and pack use too. Imported by path by the game and the server plugins; the protocol's index does
 * not re-export them.
 */
import { limits } from "./limits";
import { isRecord, safely } from "./read";

/**
 * One JSON value of a trimmed context.
 *
 * @example
 * const value: ContextValue = { wallet: { crystals: 75 }, tutorial: { step: "talk" } };
 */
export type ContextValue =
  | null
  | boolean
  | number
  | string
  | ContextValue[]
  | { [key: string]: ContextValue };

/**
 * What a cut leaves where something was: `{ "…": n }`, `n` the entries of the object or array
 * that was cut (the characters of a string, 1 for anything else). A trailing marker of an array
 * or a `"…"` key of an object counts the entries cut after the kept ones.
 *
 * @example
 * const marker: ContextMarker = { "…": 12 };
 */
export type ContextMarker = { "…": number };

/**
 * The parts of a context, in the order the byte budget measures them: the last part that still has
 * a branch is cut first.
 *
 * @example
 * const part: ContextPart = "player";
 */
export type ContextPart = "flow" | "inputs" | "perf" | "screen" | "logs" | "player" | "session";

/**
 * One frame of the flow stack: the flow and the node; the top frame also has its input.
 *
 * @example
 * const frame: ContextFrame = { flow: "board", node: "awaitIntent", input: null };
 */
export type ContextFrame = {
  /** The flow. */
  flow: string;
  /** The node. */
  node: string;
  /** The input the node got; on the top frame only. */
  input?: ContextValue;
};

/**
 * The `flow` part, as the phone builds it from `flow.state()` and, for `error.flow`, the event.
 *
 * @example
 * const flow: ContextFlow = {
 *   path: "board/merge", mode: "live", stack: [{ flow: "main", node: "board" }, { flow: "board", node: "merge", input: null }],
 *   waiting: {}, failed: "board/merge", rolledBackTo: "board", retry: true
 * };
 */
export type ContextFlow = {
  /** The position of the graph. */
  path: string;
  /** `"live"` or `"fast"`. */
  mode: string;
  /** The frames, outermost first. */
  stack: ContextFrame[];
  /** What the graph waits for: an effect (`fx`) or the answers of a gate. */
  waiting: { fx?: string; gate?: string[] };
  /** For `error.flow`: the path of the node that failed. */
  failed?: string;
  /** For `error.flow`: where the graph rolled back to. */
  rolledBackTo?: string;
  /** For `error.flow`: whether the engine retries the edge. */
  retry?: boolean;
};

/**
 * One entry of the `inputs` part, from the flow's journal: the answer at a node and where it led.
 *
 * @example
 * const entry: ContextEntry = { path: "home", outcome: "play", payload: null, next: "board/awaitIntent" };
 */
export type ContextEntry = {
  /** The node that answered. */
  path: string;
  /** The outcome it took. */
  outcome: string;
  /** The payload of the answer. */
  payload: ContextValue;
  /** The node it led to. */
  next: string;
};

/**
 * One node of the ui tree of the `screen` part: no text content, no value, no rect.
 *
 * @example
 * const node: ContextScreenNode = { key: "claim", type: "button", state: ["pressed"] };
 */
export type ContextScreenNode = {
  /** The element's key, when it has one. */
  key?: string;
  /** The tag. */
  type: string;
  /** The state flags that are true, when any is. */
  state?: string[];
  /** The children; at the depth bound one marker counts them. */
  children?: (ContextScreenNode | ContextMarker)[];
};

/**
 * The `screen` part: the scene and the ui tree, each when its plugin is in the app.
 *
 * @example
 * const screen: ContextScreen = { scene: "board", tree: { type: "column", children: [] } };
 */
export type ContextScreen = {
  /** `scenes.current()`. */
  scene?: string;
  /** `ui.tree()`, to `uiDepth` levels. */
  tree?: ContextScreenNode;
};

/**
 * The frame rate of the loop, from `time.rate()`.
 *
 * @example
 * const rate: ContextRate = { fps: 60, mode: "auto", reason: "missed", displayHz: 120, thermal: "none" };
 */
export type ContextRate = {
  /** Frames per second the loop runs at. */
  fps: number;
  /** Who decides the rate. */
  mode: string;
  /** Why the rate is what it is. */
  reason: string;
  /** The display's refresh rate, `null` until known. */
  displayHz: number | null;
  /** The shell's thermal status, `null` without a shell. */
  thermal: string | null;
};

/**
 * The `perf` part: the renderer's readings when it is in the app, the share of slow frames since
 * the last summary, the loop's rate and the device memory.
 *
 * @example
 * const perf: ContextPerf = { fps: 58, frameMs: 9.2, drawn: 58, textureMb: 412, views: 180, slowShare: 0.04, ramGb: 4 };
 */
export type ContextPerf = {
  /** Frames per second over the last second. */
  fps?: number;
  /** CPU milliseconds of one frame. */
  frameMs?: number;
  /** Frames drawn per second. */
  drawn?: number;
  /** Texture memory in MiB. */
  textureMb?: number;
  /** Display objects held for entities. */
  views?: number;
  /** Slow frames over frames since the last summary, `null` without a frame. */
  slowShare: number | null;
  /** The loop's rate. */
  rate?: ContextRate;
  /** Device memory in GB, `null` where unknown. */
  ramGb: number | null;
};

/**
 * One entry of the `logs` part. `data` only when `schema.log` lists the event, with the fields it
 * allows; `t` in seconds from the session start, negative before it.
 *
 * @example
 * const entry: ContextLog = { level: "warn", event: "save.failed", t: 312.4, data: { code: 5 } };
 */
export type ContextLog = {
  /** The level. */
  level: string;
  /** The event. */
  event: string;
  /** Seconds from the session start. */
  t: number;
  /** The fields `schema.log` allows. */
  data?: { [field: string]: ContextValue };
};

/**
 * The context an error record carries in `a.context`, trimmed: `flow` (a `ContextFlow`), `inputs`
 * (`ContextEntry[]`), `player` and `session` (the two save documents), `screen` (a
 * `ContextScreen`), `perf` (a `ContextPerf`) and `logs` (`ContextLog[]`), each where it could be
 * read. Anywhere a value may be a marker `{ "…": n }` that says something was cut. `missing` names
 * the parts that could not be read, `cut` the branches the byte budget replaced by markers
 * (`"reduced"` or `"removed"` when the packet cut it). No key containing a never-sent name, no text
 * containing the player id, none of the game's excluded paths.
 *
 * @example
 * const context: ErrorContext = {
 *   flow: { path: "board/merge", mode: "live", stack: [], waiting: {} },
 *   player: { wallet: { crystals: 75 } },
 *   missing: ["screen"],
 *   cut: ["player.album"]
 * };
 */
export type ErrorContext = {
  /** The game graph. */
  flow?: ContextValue;
  /** The last answers of the journal, oldest first. */
  inputs?: ContextValue;
  /** Performance readings. */
  perf?: ContextValue;
  /** The scene and the ui tree. */
  screen?: ContextValue;
  /** The last log entries, oldest first. */
  logs?: ContextValue;
  /** The player document of the save. */
  player?: ContextValue;
  /** The session document of the save. */
  session?: ContextValue;
  /** The parts that could not be read. */
  missing?: string[];
  /** The branches cut to fit a budget. */
  cut?: string[];
};

/**
 * What `trimContext` takes: each part as read, any value; `missing` and `cut` pass unchanged.
 *
 * @example
 * const input: ContextInput = { player: snapshot.player, session: snapshot.session, missing: ["screen"] };
 */
export type ContextInput = { readonly [Part in ContextPart]?: unknown } & {
  /** The parts that could not be read. */
  readonly missing?: readonly string[];
  /** The branches already cut. */
  readonly cut?: readonly string[];
};

/**
 * The bounds and the rules of one trim.
 *
 * @example
 * const options: TrimOptions = { ...limits.context, player: "Qm3x0c1bq7yJfT2aV9dKzA", exclude: [["session", "sheet"]] };
 */
export type TrimOptions = {
  /** Bytes of the whole context. */
  bytes: number;
  /** Values the walk visits. */
  nodes: number;
  /** Characters of a string or a key. */
  text: number;
  /** Levels of nesting below the context. */
  depth: number;
  /** Bytes of the `flow` part. */
  flowBytes: number;
  /** The player's analytics id: a string containing it is never sent. */
  player: string;
  /** Key lists the game never sends, each starting with a part name. */
  exclude: readonly (readonly string[])[];
};

/**
 * The parts in the order of the byte budget: the walk visits them so, and the last is cut first.
 *
 * @example
 * contextParts.at(-1); // "session": cut first when the context is over its bytes
 */
export const contextParts: readonly ContextPart[] = Object.freeze([
  "flow",
  "inputs",
  "perf",
  "screen",
  "logs",
  "player",
  "session"
]);

/**
 * The names a key may not contain, in any case: a field holding one of them is never sent.
 *
 * @example
 * neverSent.includes("token"); // true: "purchaseToken" and "tokens" never leave the phone
 */
export const neverSent: readonly string[] = Object.freeze([
  "playerId",
  "transactionId",
  "token",
  "proof",
  "receipt",
  "email",
  "password",
  "purchase"
]);

/** The key of a marker. */
const cutKey = "…";

/** The frames of the `flow` stack kept when its inputs alone do not bring it under its bytes. */
const flowFrames = 5;

/** The never-sent names in lower case. */
const neverSentLower = neverSent.map(name => name.toLowerCase());

/** No exclude path below this point. */
const noTails: readonly (readonly string[])[] = Object.freeze([]);

/** An object or an array being built. */
type Container = ContextValue[] | { [key: string]: ContextValue };

/** A container being built and the weight of the entries cut at its end. */
type Holder = { out: Container; cut: number };

/**
 * An object or an array being walked: its source, its keys, the next entry, what it builds, its
 * depth and the exclude paths below it. Entries are read one at a time, so a container larger than
 * the node budget is never read whole.
 */
type Cursor = {
  source: object;
  keys: readonly string[] | undefined;
  index: number;
  holder: Holder;
  depth: number;
  tails: readonly (readonly string[])[];
};

/** One entry of a container: its value, the key it is written under and the paths below it. */
type Entry = { value: unknown; key: string; tails: readonly (readonly string[])[] };

/**
 * The bytes of a text in UTF-8, counted without building an array: 1 to 4 per code point, 3 for a
 * lone surrogate (written as U+FFFD, as `utf8` does).
 *
 * @param text - The text.
 * @returns Its length in bytes; 0 for a value that is not a string.
 * @example
 * utf8Length("Привет 👋"); // 17
 */
export function utf8Length(text: string): number {
  if (typeof text !== "string") return 0;
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const point = text.codePointAt(index) ?? 0;
    if (point > 0xff_ff) {
      bytes += 4;
      index += 1;
    } else if (point < 0x80) bytes += 1;
    else bytes += point < 0x8_00 ? 2 : 3;
  }
  return bytes;
}

/**
 * The bytes of a value's JSON.
 *
 * @param value - The value.
 * @returns The UTF-8 bytes of its JSON.
 */
function bytesOf(value: ContextValue | ErrorContext): number {
  return utf8Length(JSON.stringify(value));
}

/**
 * Whether a value is a marker: an object whose one key is `"…"`, holding a number.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
function isMarker(value: unknown): value is ContextMarker {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === cutKey && typeof value[cutKey] === "number";
}

/**
 * The marker of a value that is cut: its entries, its characters, or 1.
 *
 * @param value - The value.
 * @returns The marker.
 */
function markerOf(value: unknown): ContextMarker {
  if (isMarker(value)) return { [cutKey]: value[cutKey] };
  if (Array.isArray(value) || typeof value === "string") return { [cutKey]: value.length };
  return { [cutKey]: isRecord(value) ? Object.keys(value).length : 1 };
}

/**
 * Whether a key contains a never-sent name, in any case.
 *
 * @param key - The key.
 * @returns Whether its field is never sent.
 */
function isNeverSent(key: string): boolean {
  const lower = key.toLowerCase();
  return neverSentLower.some(name => lower.includes(name));
}

/**
 * A text cut to `max` characters: 199 and `…` for 200. A surrogate pair is never split.
 *
 * @param text - The text.
 * @param max - The characters it may have.
 * @returns The text, cut when longer.
 */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return cutKey;
  let end = max - 1;
  if ((text.codePointAt(end - 1) ?? 0) > 0xff_ff) end -= 1;
  return `${text.slice(0, end)}${cutKey}`;
}

/**
 * The weight of an entry cut by the node budget: a marker or an object's `"…"` count carries its
 * own count, so a second trim gives the same count.
 *
 * @param value - The entry.
 * @param key - Its key in an object.
 * @returns How many entries it stands for.
 */
function weightOf(value: unknown, key: string): number {
  if (key === cutKey && typeof value === "number") return value;
  return isMarker(value) ? value[cutKey] : 1;
}

/**
 * Puts a value into a container being built.
 *
 * @param holder - The container.
 * @param key - The key in an object, already cut.
 * @param value - The value.
 */
function put(holder: Holder, key: string, value: ContextValue): void {
  const { out } = holder;
  if (Array.isArray(out)) out.push(value);
  else out[key] = value;
}

/**
 * A primitive as JSON keeps it: a number that is not finite becomes `null`.
 *
 * @param value - A string, number, boolean or `null`.
 * @returns The value to keep.
 */
function primitiveOf(value: string | number | boolean | null): ContextValue {
  // oxlint-disable-next-line unicorn/no-null -- JSON writes a number that is not finite as `null`
  return typeof value === "number" && !Number.isFinite(value) ? null : value;
}

/**
 * The state of one trim: the options, the nodes visited so far, the open containers and whether
 * the node budget ran out.
 */
type Walk = { options: TrimOptions; seen: number; cursors: Cursor[]; done: boolean };

/**
 * Whether a value is left out before it is counted: what JSON drops, and text holding the id.
 *
 * @param value - The value.
 * @param player - The player id.
 * @returns Whether it is removed.
 */
function isRemoved(value: unknown, player: string): boolean {
  const type = typeof value;
  if (type === "undefined" || type === "function" || type === "symbol" || type === "bigint") {
    return true;
  }
  return type === "string" && player !== "" && (value as string).includes(player);
}

/**
 * Whether a key of an object is walked: no never-sent name, no player id, not excluded here.
 *
 * @param key - The key.
 * @param player - The player id.
 * @param tails - The exclude paths below the object.
 * @returns Whether its entry is kept.
 */
function isWalked(key: string, player: string, tails: readonly (readonly string[])[]): boolean {
  if (isNeverSent(key) || (player !== "" && key.includes(player))) return false;
  return !tails.some(tail => tail.length === 1 && tail[0] === key);
}

/**
 * The exclude paths below one key: the paths that start with it, without it.
 *
 * @param tails - The exclude paths below the object.
 * @param key - The key.
 * @returns The paths below the key's value.
 */
function tailsBelow(
  tails: readonly (readonly string[])[],
  key: string
): readonly (readonly string[])[] {
  if (tails.length === 0) return noTails;
  return tails.filter(tail => tail.length > 1 && tail[0] === key).map(tail => tail.slice(1));
}

/**
 * The next entry of a container being walked, skipping the keys that are not walked. An array's
 * elements keep the exclude paths of the array.
 *
 * @param cursor - The container.
 * @param player - The player id.
 * @returns The entry, or `undefined` when the container has no more.
 */
function nextEntry(cursor: Cursor, player: string): Entry | undefined {
  const { source, keys, tails } = cursor;
  if (keys === undefined) {
    const items = source as readonly unknown[];
    if (cursor.index >= items.length) return undefined;
    const value: unknown = items[cursor.index];
    cursor.index += 1;
    return { value, key: "", tails };
  }
  while (cursor.index < keys.length) {
    const key = keys[cursor.index] ?? "";
    cursor.index += 1;
    if (!isWalked(key, player, tails)) continue;
    return { value: Reflect.get(source, key), key, tails: tailsBelow(tails, key) };
  }
  return undefined;
}

/**
 * The weight of the entries of a container not read yet, without reading their values: one each,
 * the last counted by its own weight (a marker's count or a `"…"` key's number).
 *
 * @param cursor - The container.
 * @param player - The player id.
 * @returns How many entries were cut at its end.
 */
function restOf(cursor: Cursor, player: string): number {
  const { source, keys, index, tails } = cursor;
  if (keys === undefined) {
    const items = source as readonly unknown[];
    if (index >= items.length) return 0;
    return items.length - index - 1 + weightOf(items.at(-1), "");
  }
  let count = 0;
  let last: string | undefined;
  for (let at = index; at < keys.length; at += 1) {
    const key = keys[at] ?? "";
    if (!isWalked(key, player, tails)) continue;
    count += 1;
    last = key;
  }
  return last === undefined ? 0 : count - 1 + weightOf(Reflect.get(source, last), last);
}

/**
 * Ends the walk when the node budget runs out: every open container counts what it did not read,
 * and nothing more is read.
 *
 * @param walk - The trim.
 */
function exhaust(walk: Walk): void {
  for (const cursor of walk.cursors) cursor.holder.cut += restOf(cursor, walk.options.player);
  walk.cursors.length = 0;
  walk.done = true;
}

/**
 * Visits one value: drops it, cuts it, keeps it, or opens its container for the walk.
 *
 * @param walk - The trim.
 * @param entry - The value, its key and the exclude paths below it.
 * @param holder - The container it goes into.
 * @param depth - Its level of nesting below the context.
 * @param holders - Every container built, for the markers of their cut ends.
 */
function visit(walk: Walk, entry: Entry, holder: Holder, depth: number, holders: Holder[]): void {
  const { value, key } = entry;
  const { options } = walk;
  if (isRemoved(value, options.player)) return;
  if (walk.seen >= options.nodes) {
    holder.cut += weightOf(value, key);
    exhaust(walk);
    return;
  }
  walk.seen += 1;
  const name = cutText(key, options.text);
  if (typeof value !== "object" || value === null) {
    const kept = primitiveOf(value as string | number | boolean | null);
    put(holder, name, typeof kept === "string" ? cutText(kept, options.text) : kept);
    return;
  }
  if (isMarker(value) || depth > options.depth) {
    put(holder, name, markerOf(value));
    return;
  }
  const opened: Holder = { out: Array.isArray(value) ? [] : {}, cut: 0 };
  holders.push(opened);
  put(holder, name, opened.out);
  const keys = Array.isArray(value) ? undefined : Object.keys(value);
  walk.cursors.push({ source: value, keys, index: 0, holder: opened, depth, tails: entry.tails });
}

/**
 * Walks one part within the shared node budget and the rules, one entry at a time and without
 * recursion: the work is bounded by `nodes`, whatever the size of the part.
 *
 * @param walk - The trim.
 * @param value - The part as read.
 * @param tails - The exclude paths below the part.
 * @returns The trimmed part, or `undefined` when nothing of it is kept.
 */
function walkPart(
  walk: Walk,
  value: unknown,
  tails: readonly (readonly string[])[]
): ContextValue | undefined {
  const root: Holder = { out: {}, cut: 0 };
  const holders: Holder[] = [];
  visit(walk, { value, key: "part", tails }, root, 1, holders);
  for (let cursor = walk.cursors.at(-1); cursor !== undefined; cursor = walk.cursors.at(-1)) {
    const entry = nextEntry(cursor, walk.options.player);
    if (entry === undefined) walk.cursors.pop();
    else visit(walk, entry, cursor.holder, cursor.depth + 1, holders);
  }
  for (const holder of holders) {
    if (holder.cut === 0) continue;
    if (Array.isArray(holder.out)) holder.out.push({ [cutKey]: holder.cut });
    else holder.out[cutKey] = holder.cut;
  }
  const out = root.out as { [key: string]: ContextValue };
  if (Object.hasOwn(out, "part")) return out.part;
  return root.cut > 0 ? { [cutKey]: root.cut } : undefined;
}

/**
 * Whether a value is a plain object of a context.
 *
 * @param value - The value.
 * @returns Whether its keys can be read and written.
 */
function isObjectValue(value: ContextValue | undefined): value is { [key: string]: ContextValue } {
  return isRecord(value);
}

/**
 * Brings the `flow` part under its bytes: the frame inputs become markers, the deepest last; still
 * over, the stack keeps its top 5 frames after one marker.
 *
 * @param flow - The trimmed `flow` part.
 * @param flowBytes - Its bytes.
 * @returns The part within its bytes as far as these two cuts go.
 */
function boundFlow(flow: ContextValue, flowBytes: number): ContextValue {
  if (!isObjectValue(flow) || !Array.isArray(flow.stack) || bytesOf(flow) <= flowBytes) {
    return flow;
  }
  const frames = [...flow.stack];
  const bounded = { ...flow, stack: frames };
  for (const [index, frame] of frames.entries()) {
    if (bytesOf(bounded) <= flowBytes) return bounded;
    if (!isObjectValue(frame) || !Object.hasOwn(frame, "input") || isMarker(frame.input)) continue;
    frames[index] = { ...frame, input: markerOf(frame.input) };
  }
  const real = frames.filter(frame => !isMarker(frame));
  if (bytesOf(bounded) <= flowBytes || real.length <= flowFrames) return bounded;
  let dropped = 0;
  for (const frame of frames.slice(0, -flowFrames)) dropped += weightOf(frame, "");
  bounded.stack = [{ [cutKey]: dropped }, ...frames.slice(-flowFrames)];
  return bounded;
}

/** A context being trimmed: the parts and the lists. */
type Draft = ErrorContext;

/**
 * Replaces the largest top-level branches of one part by markers while the context is over its
 * bytes, counting the gain without measuring the whole context each time; measured at the end.
 *
 * @param draft - The context.
 * @param part - The part.
 * @param budget - The bytes and the size now.
 * @param budget.bytes - The bytes of the whole context.
 * @param budget.size - The bytes it has now.
 * @returns The bytes of the context after the cuts.
 */
function cutBranches(
  draft: Draft,
  part: ContextPart,
  budget: { bytes: number; size: number }
): number {
  const value = draft[part];
  if ((!Array.isArray(value) && !isObjectValue(value)) || isMarker(value)) return budget.size;
  const container = value;
  const branches = Object.entries(container)
    .filter(([, child]) => !isMarker(child))
    .map(([key, child]) => ({ key, child, bytes: bytesOf(child) }))
    .toSorted((first, second) => second.bytes - first.bytes);
  let size = budget.size;
  for (const { key, child, bytes } of branches) {
    if (size <= budget.bytes) break;
    const replacement = markerOf(child);
    const name = `${part}.${key}`;
    const gain = bytes - bytesOf(replacement) - bytesOf(name) - 1;
    if (gain <= 0) continue;
    if (Array.isArray(container)) container[Number(key)] = replacement;
    else container[key] = replacement;
    draft.cut = [...(draft.cut ?? []), name];
    size -= gain;
  }
  return bytesOf(draft);
}

/**
 * Brings the whole context under its bytes: branches of the last part that still has one, then
 * whole parts from the last; a context that still does not fit is `{ cut: ["removed"] }`.
 *
 * @param draft - The context.
 * @param bytes - Its bytes.
 * @returns The context within its bytes.
 */
function fitBytes(draft: Draft, bytes: number): ErrorContext {
  let size = bytesOf(draft);
  for (const part of [...contextParts].toReversed()) {
    for (let before = Number.POSITIVE_INFINITY; size > bytes && size < before; ) {
      before = size;
      size = cutBranches(draft, part, { bytes, size });
    }
  }
  for (const part of [...contextParts].toReversed()) {
    const value = draft[part];
    if (size <= bytes) break;
    if (value === undefined || isMarker(value)) continue;
    draft[part] = markerOf(value);
    draft.cut = [...(draft.cut ?? []), part];
    size = bytesOf(draft);
  }
  return size <= bytes ? draft : { cut: ["removed"] };
}

/**
 * The strings of a list, or none.
 *
 * @param value - The list.
 * @returns Its strings.
 */
function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/**
 * Trims an error context on the phone: one bounded walk over the parts in the order `flow`,
 * `inputs`, `perf`, `screen`, `logs`, `player`, `session` (at most `nodes` values visited, a
 * string or key over `text` characters cut to 199 and `…`, an object or array past `depth` cut),
 * leaving out every key containing a never-sent name in any case, every string containing the
 * player id and every path of `exclude` (an array met on a path applies the rest of it to each
 * element). Every cut leaves a marker `{ "…": n }`. Then the `flow` part is brought under
 * `flowBytes` and the whole context under `bytes`: while over, the largest top-level branch of the
 * last part that still has one becomes a marker and is listed in `cut`. `missing` and `cut` pass
 * unchanged, and so does a marker: a second trim with the same options gives the same context.
 * Reads the parts as they are, with no copy; may throw when a read of the game's state throws,
 * which the caller catches.
 *
 * @param input - The parts as read, and `missing`.
 * @param options - The bounds, the player id and the exclude paths.
 * @returns The trimmed context.
 * @example
 * const context = trimContext(
 *   { player: { wallet: { crystals: 75 }, purchases: ["GPA.33"] }, missing: ["screen"] },
 *   { ...limits.context, player: "Qm3x0c1bq7yJfT2aV9dKzA", exclude: [] }
 * );
 * // { player: { wallet: { crystals: 75 } }, missing: ["screen"] }: "purchases" holds a never-sent name
 */
export function trimContext(input: ContextInput, options: TrimOptions): ErrorContext {
  const walk: Walk = { options, seen: 0, cursors: [], done: false };
  const draft: Draft = {};
  for (const part of contextParts) {
    const value = input[part];
    if (isRemoved(value, options.player)) continue;
    const tails = options.exclude.filter(path => path[0] === part).map(path => path.slice(1));
    if (tails.some(tail => tail.length === 0)) continue;
    if (walk.done) {
      draft[part] = { [cutKey]: weightOf(value, "") };
      continue;
    }
    const trimmed = walkPart(walk, value, tails);
    if (trimmed === undefined) continue;
    draft[part] = part === "flow" ? boundFlow(trimmed, options.flowBytes) : trimmed;
  }
  const missing = stringsOf(input.missing);
  const cut = stringsOf(input.cut);
  if (missing.length > 0) draft.missing = missing;
  if (cut.length > 0) draft.cut = cut;
  return fitBytes(draft, options.bytes);
}

/**
 * Copies a value the server received, without recursion, leaving out keys containing a
 * never-sent name and strings containing the player id. Stops at the node ceiling.
 *
 * @param value - The context as received.
 * @param player - The packet's player id.
 * @returns The copy, or `undefined` past `limits.context.maxNodes` values.
 */
function cleanCopy(value: Record<string, unknown>, player: string): ContextValue | undefined {
  const root: { [key: string]: ContextValue } = {};
  const tasks: [unknown, Container, string][] = [[value, root, "context"]];
  let nodes = 1;
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    const [raw, into, key] = task;
    if (isRemoved(raw, player)) continue;
    if (typeof raw !== "object" || raw === null) {
      placeValue(into, key, primitiveOf(raw as string | number | boolean | null));
      continue;
    }
    const container: Container = Array.isArray(raw) ? [] : {};
    placeValue(into, key, container);
    nodes += Array.isArray(raw) ? raw.length : Object.keys(raw).length;
    if (nodes > limits.context.maxNodes) return undefined;
    pushChildren(tasks, container, childrenOf(raw, player));
  }
  return root.context;
}

/**
 * Queues the entries of a container so that the first is taken first.
 *
 * @param tasks - The work still to do, the next one last.
 * @param container - The copy the entries go into.
 * @param children - The value and key of each entry, in order.
 */
function pushChildren(
  tasks: [unknown, Container, string][],
  container: Container,
  children: readonly [unknown, string][]
): void {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index];
    if (child !== undefined) tasks.push([child[0], container, child[1]]);
  }
}

/**
 * Puts a copied value into its container: pushed to an array, set by key in an object.
 *
 * @param into - The container.
 * @param key - The key in an object.
 * @param kept - The value.
 */
function placeValue(into: Container, key: string, kept: ContextValue): void {
  if (Array.isArray(into)) into.push(kept);
  else into[key] = kept;
}

/**
 * The entries of a received container that are walked: every element of an array, and the keys of
 * an object that hold no never-sent name and no player id.
 *
 * @param raw - The array or object.
 * @param player - The packet's player id.
 * @returns The value and key of each entry, in order.
 */
function childrenOf(raw: object, player: string): [unknown, string][] {
  if (Array.isArray(raw)) return (raw as unknown[]).map(item => [item, ""]);
  return Object.keys(raw)
    .filter(name => !isNeverSent(name) && !(player !== "" && name.includes(player)))
    .map(name => [Reflect.get(raw, name), name]);
}

/**
 * Re-checks a context a packet carries, on the server: removes every key containing a never-sent
 * name and every string containing the packet's player id, walking without recursion, and applies
 * no text bound, no depth bound, no byte ladder and no exclude, so a game's own bounds hold. Keeps
 * the known parts, `missing` and `cut` (lists of strings). A context that is not a plain object,
 * has more than `limits.context.maxNodes` values or is over `limits.context.maxBytes` after the
 * removals is dropped: `undefined`. Never throws.
 *
 * @param value - The context as received.
 * @param player - The packet's player id.
 * @returns The context to store, or `undefined` to drop it.
 * @example
 * const kept = checkContext(record.a.context, packet.player.id);
 * if (kept === undefined) droppedFields += 1;
 */
export function checkContext(value: unknown, player: string): ErrorContext | undefined {
  return safely(
    () => readContext(value, player),
    // oxlint-disable-next-line unicorn/no-useless-undefined -- a context that cannot be read is dropped
    () => undefined
  );
}

/**
 * Reads a received context: the known parts and the two lists, after the removals.
 *
 * @param value - The context as received.
 * @param player - The packet's player id.
 * @returns The context to store, or `undefined` to drop it.
 */
function readContext(value: unknown, player: string): ErrorContext | undefined {
  if (!isRecord(value)) return undefined;
  const copy = cleanCopy(value, typeof player === "string" ? player : "");
  if (!isObjectValue(copy) || bytesOf(copy) > limits.context.maxBytes) return undefined;
  const context: ErrorContext = {};
  for (const part of contextParts) {
    const kept = copy[part];
    if (kept !== undefined) context[part] = kept;
  }
  for (const list of ["missing", "cut"] as const) {
    if (Array.isArray(copy[list])) context[list] = stringsOf(copy[list]);
  }
  return context;
}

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

/** The code points below this take one byte in UTF-8. */
const oneByteBelow = 0x80;

/** The code points below this take two bytes in UTF-8. */
const twoBytesBelow = 0x8_00;

/** The last code point of the basic plane; a code point above it is a surrogate pair, 4 bytes. */
const lastBasicPoint = 0xff_ff;

/** The parts from the last: the order in which the byte budget cuts them. */
const partsLastFirst: readonly ContextPart[] = contextParts.toReversed();

/** No exclude path below this point. */
const noTails: readonly (readonly string[])[] = Object.freeze([]);

/** An object or an array being built. */
type Container = ContextValue[] | { [key: string]: ContextValue };

/** A container being built and the weight of the entries cut at its end. */
type Holder = { out: Container; cut: number };

/**
 * An object or an array being walked: its source, its keys, the next entry, what it builds, its
 * depth and the exclude paths below it. Values are read one at a time and every step spends the
 * node budget, so a container larger than the budget is never read whole: only the list of keys of
 * one plain object is taken at once.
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
    if (point > lastBasicPoint) {
      bytes += 4;
      index += 1;
    } else if (point < oneByteBelow) bytes += 1;
    else bytes += point < twoBytesBelow ? 2 : 3;
  }
  return bytes;
}

/**
 * Whether a text holds the player's id. An empty id is held by no text.
 *
 * @param text - The text.
 * @param player - The player id.
 * @returns Whether the text contains it.
 * @example
 * holdsPlayer("board/Qm3x0c1bq7yJfT2aV9dKzA", "Qm3x0c1bq7yJfT2aV9dKzA"); // true
 */
export function holdsPlayer(text: string, player: string): boolean {
  return player !== "" && text.includes(player);
}

/**
 * A text with every occurrence of the player's id replaced by `…`. An empty id replaces nothing.
 *
 * @param text - The text.
 * @param player - The player id.
 * @returns The text without the id.
 * @example
 * withoutPlayer("save of Qm3x0c1bq7yJfT2aV9dKzA failed", "Qm3x0c1bq7yJfT2aV9dKzA"); // "save of … failed"
 */
export function withoutPlayer(text: string, player: string): string {
  return player === "" ? text : text.replaceAll(player, cutKey);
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
 * Whether a value is a plain object of a game: its own keys are its content. A typed array, a
 * buffer, a `Map`, a `Set` or a `Date` is not, and no key of it is ever listed.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * The count a plain object carries when it is a marker: its one key is `"…"`, holding a number.
 * Takes the number of its keys, listed by the caller, so that no key is listed here.
 *
 * @param value - The plain object.
 * @param count - How many keys it has.
 * @returns The count it carries, or `undefined` when it is no marker.
 */
function markerCount(value: Record<string, unknown>, count: number): number | undefined {
  if (count !== 1 || !Object.prototype.propertyIsEnumerable.call(value, cutKey)) return undefined;
  const held = value[cutKey];
  return typeof held === "number" ? held : undefined;
}

/**
 * Whether a value is a marker: an object whose one key is `"…"`, holding a number.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
function isMarker(value: unknown): value is ContextMarker {
  return isPlainObject(value) && markerCount(value, Object.keys(value).length) !== undefined;
}

/**
 * The marker of a value that is cut: its entries, its characters, or 1. The keys of a plain object
 * are listed once.
 *
 * @param value - The value.
 * @returns The marker.
 */
function markerOf(value: unknown): ContextMarker {
  if (Array.isArray(value) || typeof value === "string") return { [cutKey]: value.length };
  if (!isPlainObject(value)) return { [cutKey]: 1 };
  const count = Object.keys(value).length;
  return { [cutKey]: markerCount(value, count) ?? count };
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
  if ((text.codePointAt(end - 1) ?? 0) > lastBasicPoint) end -= 1;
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
 * Sets a key of an object being built. The key `__proto__` is defined as an own key: assigned, it
 * would set the prototype of the copy, hide what it holds from every count and make the copy
 * inherit fields nobody sent.
 *
 * @param out - The object.
 * @param key - The key.
 * @param value - The value.
 */
function setKey(out: { [key: string]: ContextValue }, key: string, value: ContextValue): void {
  if (key === "__proto__") {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    });
  } else out[key] = value;
}

/**
 * Puts a value into a container being built: pushed to an array, set by key in an object.
 *
 * @param into - The container.
 * @param key - The key in an object, already cut.
 * @param value - The value.
 */
function placeValue(into: Container, key: string, value: ContextValue): void {
  if (Array.isArray(into)) into.push(value);
  else setKey(into, key, value);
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
 * The state of one trim: the options, the nodes visited so far, the open containers, whether the
 * node budget ran out and the key counts of the plain objects met, so that an object that many
 * entries point at is listed once.
 */
type Walk = {
  options: TrimOptions;
  seen: number;
  cursors: Cursor[];
  done: boolean;
  counts: Map<object, number>;
};

/** What a visited container becomes: a marker, or the keys to walk (`undefined` for an array). */
type Shape = { marker: ContextMarker } | { keys: readonly string[] | undefined };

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
  return typeof value === "string" && holdsPlayer(value, player);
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
  if (isNeverSent(key) || holdsPlayer(key, player)) return false;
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
 * The next entry of a container being walked: one step, whatever the entry. A key that is not
 * walked (a never-sent name, the player id, an excluded path) is a step with no value, which is
 * never read, so the caller counts it and drops it. An array's elements keep the exclude paths of
 * the array.
 *
 * @param cursor - The container.
 * @param player - The player id.
 * @returns The entry, or `undefined` when the container has no more.
 */
function nextEntry(cursor: Cursor, player: string): Entry | undefined {
  const { source, keys, tails } = cursor;

  // An array: the element at the index, which a hole reads as `undefined`.
  if (keys === undefined) {
    const items = source as readonly unknown[];
    if (cursor.index >= items.length) return undefined;
    const value: unknown = items[cursor.index];
    cursor.index += 1;
    return { value, key: "", tails };
  }

  // An object: the key at the index; its value is read only when the key is walked.
  if (cursor.index >= keys.length) return undefined;
  const key = keys[cursor.index] ?? "";
  cursor.index += 1;
  if (!isWalked(key, player, tails)) return { value: undefined, key, tails };
  return { value: Reflect.get(source, key), key, tails: tailsBelow(tails, key) };
}

/**
 * The weight of the entries of a container not read yet, in no more than one read and one key
 * test, whatever their number: one each, the last counted by its own weight (a marker's count or a
 * `"…"` key's number) unless its key is not walked, which is never read.
 *
 * @param cursor - The container.
 * @param player - The player id.
 * @returns How many entries were cut at its end.
 */
function restOf(cursor: Cursor, player: string): number {
  const { source, keys, index, tails } = cursor;

  // An array: the elements left, the last by its weight.
  if (keys === undefined) {
    const items = source as readonly unknown[];
    if (index >= items.length) return 0;
    return items.length - index - 1 + weightOf(items.at(-1), "");
  }

  // An object: the keys left, whether walked or not, the last by its weight.
  const left = keys.length - index;
  if (left <= 0) return 0;
  const last = keys.at(-1) ?? "";
  const lastWeight = isWalked(last, player, tails) ? weightOf(Reflect.get(source, last), last) : 1;
  return left - 1 + lastWeight;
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

  // Every step spends the budget, a removed or skipped entry too; with none left it is only counted.
  if (walk.seen >= options.nodes) {
    holder.cut += weightOf(value, key);
    exhaust(walk);
    return;
  }
  walk.seen += 1;
  if (isRemoved(value, options.player)) return;

  // A primitive is kept as JSON keeps it, its text cut.
  const name = cutText(key, options.text);
  if (typeof value !== "object" || value === null) {
    const kept = primitiveOf(value as string | number | boolean | null);
    placeValue(holder.out, name, typeof kept === "string" ? cutText(kept, options.text) : kept);
    return;
  }

  // What is no plain object or array (a buffer, a Map), a marker met again and what is too deep
  // become a marker.
  const shape = shapeOf(walk, value, depth);
  if ("marker" in shape) {
    placeValue(holder.out, name, shape.marker);
    return;
  }

  // A container is built empty and opened for the walk, with the keys listed for this visit.
  const opened: Holder = { out: Array.isArray(value) ? [] : {}, cut: 0 };
  holders.push(opened);
  placeValue(holder.out, name, opened.out);
  const { keys } = shape;
  walk.cursors.push({ source: value, keys, index: 0, holder: opened, depth, tails: entry.tails });
}

/**
 * What an object or array met by the walk becomes. The keys of a plain object are listed once for
 * the visit and their number is kept for the walk: a too-deep object needs only its count, so one
 * that many entries point at is listed once, not once per entry.
 *
 * @param walk - The trim.
 * @param value - The object or array.
 * @param depth - Its level of nesting below the context.
 * @returns A marker, or the keys of the container to open.
 */
function shapeOf(walk: Walk, value: object, depth: number): Shape {
  const isTooDeep = depth > walk.options.depth;
  if (Array.isArray(value)) {
    return isTooDeep ? { marker: { [cutKey]: value.length } } : { keys: undefined };
  }

  // A buffer, a Map or a Date: one entry, none of its keys listed.
  if (!isPlainObject(value)) return { marker: { [cutKey]: 1 } };

  // Too deep: the count is enough, taken from the walk's memory when this object was listed.
  if (isTooDeep) {
    let count = walk.counts.get(value);
    if (count === undefined) {
      count = Object.keys(value).length;
      walk.counts.set(value, count);
    }
    return { marker: { [cutKey]: markerCount(value, count) ?? count } };
  }

  // In reach: the keys are listed once, for the marker test, the count and the cursor.
  const keys = Object.keys(value);
  walk.counts.set(value, keys.length);
  const carried = markerCount(value, keys.length);
  return carried === undefined ? { keys } : { marker: { [cutKey]: carried } };
}

/**
 * Walks one part within the shared node budget and the rules, one entry at a time and without
 * recursion: every step, removed and skipped entries included, spends the budget, so the work is
 * bounded by `nodes` whatever the size of the part (the keys of one plain object are listed once).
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
  // The part goes into a root holder under one key; the walk opens its containers from there.
  const root: Holder = { out: {}, cut: 0 };
  const holders: Holder[] = [];
  visit(walk, { value, key: "part", tails }, root, 1, holders);

  // Walk the innermost open container, one entry at a time, until none is open.
  for (let cursor = walk.cursors.at(-1); cursor !== undefined; cursor = walk.cursors.at(-1)) {
    const entry = nextEntry(cursor, walk.options.player);
    if (entry === undefined) walk.cursors.pop();
    else visit(walk, entry, cursor.holder, cursor.depth + 1, holders);
  }

  // A container that lost entries to the budget ends with a marker counting them.
  for (const holder of holders) {
    if (holder.cut === 0) continue;
    if (Array.isArray(holder.out)) holder.out.push({ [cutKey]: holder.cut });
    else holder.out[cutKey] = holder.cut;
  }

  // The part, or a marker when only the budget saw it, or nothing.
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

/** A `flow` part with a `stack` list: the one `boundFlow` can cut. */
type StackedFlow = { [key: string]: ContextValue; stack: ContextValue[] };

/**
 * Whether a `flow` part is an object with a `stack` list.
 *
 * @param flow - The trimmed `flow` part.
 * @returns Whether it has a stack to bound.
 */
function hasBoundableStack(flow: ContextValue): flow is StackedFlow {
  return isObjectValue(flow) && Array.isArray(flow.stack);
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
  // A flow with no stack, or one that fits, is left as it is.
  if (!hasBoundableStack(flow) || bytesOf(flow) <= flowBytes) return flow;

  // First cut: the frame inputs become markers, outermost first, until it fits.
  const frames = [...flow.stack];
  const bounded = { ...flow, stack: frames };
  for (const [index, frame] of frames.entries()) {
    if (bytesOf(bounded) <= flowBytes) return bounded;
    const hasUnmarkedInput =
      isObjectValue(frame) && Object.hasOwn(frame, "input") && !isMarker(frame.input);
    if (!hasUnmarkedInput) continue;
    frames[index] = { ...frame, input: markerOf(frame.input) };
  }

  // Second cut: still over, the stack keeps its top frames after one marker counting the rest.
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
  // Only an object or an array that is not already a marker has branches.
  const value = draft[part];
  const hasBranches = (Array.isArray(value) || isObjectValue(value)) && !isMarker(value);
  if (!hasBranches) return budget.size;
  const container = value;

  // The branches that are not markers yet, the largest first.
  const branches = Object.entries(container)
    .filter(([, child]) => !isMarker(child))
    .map(([key, child]) => ({ key, child, bytes: bytesOf(child) }))
    .toSorted((first, second) => second.bytes - first.bytes);

  // Replace them by markers while over, each listed in `cut`, when the marker is smaller.
  let size = budget.size;
  for (const { key, child, bytes } of branches) {
    if (size <= budget.bytes) break;
    const replacement = markerOf(child);
    const name = `${part}.${key}`;
    const gain = bytes - bytesOf(replacement) - bytesOf(name) - 1;
    if (gain <= 0) continue;
    if (Array.isArray(container)) container[Number(key)] = replacement;
    else setKey(container, key, replacement);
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
  // First ladder: branches of each part from the last, while the size still shrinks.
  let size = bytesOf(draft);
  for (const part of partsLastFirst) {
    for (let before = Number.POSITIVE_INFINITY; size > bytes && size < before; ) {
      before = size;
      size = cutBranches(draft, part, { bytes, size });
    }
  }

  // Second ladder: whole parts from the last, each listed in `cut`.
  for (const part of partsLastFirst) {
    const value = draft[part];
    if (size <= bytes) break;
    if (value === undefined || isMarker(value)) continue;
    draft[part] = markerOf(value);
    draft.cut = [...(draft.cut ?? []), part];
    size = bytesOf(draft);
  }

  // What does not fit after both is removed.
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
  const walk: Walk = { options, seen: 0, cursors: [], done: false, counts: new Map() };
  const draft: Draft = {};

  // Walk the parts in order within one budget; a part left out whole is never read.
  for (const part of contextParts) {
    const value = input[part];
    if (isRemoved(value, options.player)) continue;
    const tails = options.exclude.filter(path => path[0] === part).map(path => path.slice(1));
    if (tails.some(tail => tail.length === 0)) continue;

    // After the budget ran out a part is only a marker counting what it holds.
    if (walk.done) {
      draft[part] = { [cutKey]: weightOf(value, "") };
      continue;
    }
    const trimmed = walkPart(walk, value, tails);
    if (trimmed === undefined) continue;
    draft[part] = part === "flow" ? boundFlow(trimmed, options.flowBytes) : trimmed;
  }

  // The two lists pass unchanged.
  const missing = stringsOf(input.missing);
  const cut = stringsOf(input.cut);
  if (missing.length > 0) draft.missing = missing;
  if (cut.length > 0) draft.cut = cut;

  // Then the whole context is brought under its bytes.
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

    // Drop what JSON drops and text holding the id.
    if (isRemoved(raw, player)) continue;

    // Keep a primitive as JSON keeps it.
    if (typeof raw !== "object" || raw === null) {
      placeValue(into, key, primitiveOf(raw as string | number | boolean | null));
      continue;
    }

    // Open a container: count its entries against the ceiling and queue them.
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
    .filter(name => !isNeverSent(name) && !holdsPlayer(name, player))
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
 * checkContext(
 *   { player: { gold: 1, purchaseToken: "t-1" }, missing: ["screen"], extra: 1 },
 *   "Qm3x0c1bq7yJfT2aV9dKzA"
 * );
 * // { player: { gold: 1 }, missing: ["screen"] }: the token and the unknown key are gone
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

  // The copy holds everything that is returned, own keys only; its bytes are the bound.
  const copy = cleanCopy(value, typeof player === "string" ? player : "");
  if (!isObjectValue(copy) || bytesOf(copy) > limits.context.maxBytes) return undefined;

  // Only the known parts and the two lists, each read as an own key of the copy.
  const context: ErrorContext = {};
  for (const part of contextParts) {
    const kept = Object.hasOwn(copy, part) ? copy[part] : undefined;
    if (kept !== undefined) context[part] = kept;
  }
  for (const list of ["missing", "cut"] as const) {
    if (Object.hasOwn(copy, list) && Array.isArray(copy[list])) {
      context[list] = stringsOf(copy[list]);
    }
  }
  return context;
}

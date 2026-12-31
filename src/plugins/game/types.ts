/**
 * @file game plugin — types: the config, the seams, the state, the public API, the two events, the
 * typed creators of `trackOf`, and the part of the kernel context the modules read (specs 03, 04).
 */
import type { EnvApi, LogApi } from "@moku-labs/common/browser";
import type { PluginCtx } from "@moku-labs/core";
import type { Flow, Lifecycle, Model } from "@moku-labs/game";
import type {
  Control,
  FieldKind,
  LossCounts,
  PacketFrom,
  PacketRecord,
  Platform,
  Schema,
  SchemaInput
} from "../../protocol";

/**
 * The transport limits of contract 01 and the dev switch. A number may only be lowered: one above
 * the protocol limit is clamped down by `settings`.
 *
 * @example
 * const transport: TransportSettings = {
 *   records: 300, packetBytes: 48_000, queuePackets: 20, queueDays: 7,
 *   storageBytes: 200_000, packetsPerDay: 30, requestMs: 5000, dev: "auto"
 * };
 */
export type TransportSettings = {
  /** Records in a packet, at most 300. */
  records: number;
  /** Bytes of a packet body, at most 48 000. */
  packetBytes: number;
  /** Packets waiting on the phone, at most 20. */
  queuePackets: number;
  /** Days a waiting packet is kept, at most 7. */
  queueDays: number;
  /** Storage on the phone in bytes, at most 200 000. */
  storageBytes: number;
  /** Packets sent a day, at most 30. */
  packetsPerDay: number;
  /** Time limit of a request in milliseconds. */
  requestMs: number;
  /** `"auto"`: log instead of sending in a dev build or the editor; `"log"`; `"send"`. */
  dev: "auto" | "log" | "send";
};

/**
 * The bounds of the error context, every member filled in: what `settings` makes of
 * `Config.context`. `inputs`, `logs` or `uiDepth` at 0 leaves that part out.
 *
 * @example
 * const context: ContextSettings = {
 *   enabled: true, bytes: 24_000, nodes: 4000, text: 200, depth: 10, inputs: 10, logs: 30, uiDepth: 4
 * };
 */
export type ContextSettings = {
  /** `false`: an error is sent with no context and nothing is read from the engine. */
  enabled: boolean;
  /** Bytes of the whole context, at most `limits.context.maxBytes`. */
  bytes: number;
  /** Values the walk visits, at most `limits.context.maxNodes`. */
  nodes: number;
  /** Characters of a string or a key. */
  text: number;
  /** Levels of nesting below the context. */
  depth: number;
  /** Journal entries of the `inputs` part. */
  inputs: number;
  /** Log entries of the `logs` part. */
  logs: number;
  /** Levels of the ui tree of the `screen` part. */
  uiDepth: number;
};

/**
 * What the phone says about itself, read by `Seams.device` (spec 03; `region` from spec 04).
 *
 * @example
 * const device: Device = {
 *   platform: "android", os: "14", device: "SM-A266B", ramGb: 4, locale: "ru", region: "UA"
 * };
 */
export type Device = {
  /** The platform. */
  platform: Platform;
  /** OS version, or `""`. */
  os: string;
  /** Device model, `null` where the page cannot read it. */
  device: string | null;
  /** Device memory in GB, `null` where unknown. */
  ramGb: number | null;
  /** The language of the page. */
  locale: string;
  /** The region subtag of the device's settings, two capital letters, or `""`. */
  region: string;
};

/**
 * The outside world of the plugin: network, storage, clocks, randomness, the signature check and
 * the device. The defaults (`realSeams`) are defensive; tests and `chaos(kind)` replace them.
 *
 * @example
 * const seams: Partial<Seams> = { now: () => 1_796_472_000_000, random: () => "Qm3x0c1bq7yJfT2aV9dKzA" };
 */
export type Seams = {
  /** The network: `globalThis.fetch` by default. */
  fetch: (
    url: string,
    init: { method: string; body?: string; signal: AbortSignal }
  ) => Promise<{ status: number; text(): Promise<string> }>;
  /** Synchronous storage under the prefix `moku.analytics.`: `localStorage` by default. */
  storage: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
  };
  /** Wall clock in milliseconds. */
  now: () => number;
  /** A counter in milliseconds that only grows while the page lives (`performance.now`). */
  ticks: () => number;
  /** A new random id: 22 base64url characters from 16 random bytes. */
  random: () => string;
  /** ECDSA P-256 check of `signature` over `text` with the public `key` (base64url, raw). */
  verify: (key: string, text: string, signature: string) => Promise<boolean>;
  /** What the phone says about itself. */
  device: () => Device;
};

/**
 * One way every seam of `chaos(kind)` fails: it throws, it never settles, the storage is full, or
 * the wall clock jumps a year back and forth.
 *
 * @example
 * const kind: ChaosKind = "stalls";
 */
export type ChaosKind = "throws" | "stalls" | "full" | "jumps";

/**
 * The game's function that says where the player is: it builds the `state` text of
 * `session.start` and of `session.end` from the save. `player` and `session` are the two committed
 * documents of the save (`model.store.snapshot()`), typed `unknown` because the plugin does not
 * know the game's save types: the game narrows them inside. `now` is the game time in
 * milliseconds: the server time while a signed sample holds, else the device clock.
 *
 * The contract, which the plugin keeps by leaving the field out and never by more:
 * - Synchronous. An `async` function returns a promise, which is not a text: no `state` is sent.
 * - At most 160 characters (`limits.stateChars`) of the letters `A-Z a-z`, the digits, the space
 *   and `: . , / -`. The empty text, a longer text or any other character sends no `state`; a text
 *   is never cut.
 * - Never the player id: a text that holds it sends no `state`.
 * - Never anything a person typed (a name, a chat line). The package cannot check that: it is the
 *   game's obligation.
 * - A throw or any other return value sends no `state` and has no other effect: the record is
 *   written, nothing is logged, nothing is counted, the fuse is not touched.
 * - Called at most once for a session's start and once at every background, never at an end: a
 *   `session.end` carries the text of the session's last background.
 * - It cannot be interrupted, so it must be cheap: no I/O, no walk of a large list, no JSON. It
 *   reads the two documents and joins a text.
 *
 * @param player - The committed player document of the save.
 * @param session - The committed session document of the save.
 * @param now - The game time in milliseconds.
 * @returns The state text.
 * @example
 * // Level, step and live event: "L12 X15 E05:4/tea".
 * const state: StateReader = (player, session) => {
 *   const { level, step } = session as { level: number; step: number };
 *   const { event } = player as { event: { id: string; day: number; name: string } };
 *   return `L${level} X${step} E${event.id}:${event.day}/${event.name}`;
 * };
 */
export type StateReader = (player: unknown, session: unknown, now: number) => string;

/**
 * The config of the game plugin. `project: ""` switches the plugin off. `transport` and `seams` are
 * partial: config merge is shallow, so `settings` fills every missing member from the defaults.
 *
 * @example
 * createApp({ plugins: [analyticsPlugin], pluginConfigs: { analytics: { project: "mm", key: "k3y", schema } } });
 */
export type Config = {
  /** Project id printed by `project:create`; `""` switches the plugin off. */
  project: string;
  /** The analytics server, for example `"https://analytics.kitto.studio"`. */
  endpoint: string;
  /** Project key: not a secret, signs packets. */
  key: string;
  /** Public ECDSA P-256 key (base64url, raw) that checks the server time. */
  timeKey: string;
  /** App version, by hand until engine request E-2. */
  version: string;
  /** Build number, by hand until engine request E-2. */
  build: number;
  /**
   * The short hash of the commit the build was made from: 7 lowercase hex characters, `-dirty`
   * after them for a build from a changed tree. `""` (the default) or any text that is not a commit
   * sends no `from.commit`: leave it `""` on dev, scenario and test pages.
   */
  commit: string;
  /**
   * Builds the `state` text of `session.start` and `session.end`; see `StateReader`. Absent: no
   * `state` is sent.
   */
  state?: StateReader;
  /** The game's schema, from `defineSchema`. */
  schema: Schema;
  /** Transport limits; each may only be lowered. */
  transport: Partial<TransportSettings>;
  /** Sessions: a background longer than `backgroundSeconds` ends the session. */
  sessions: { backgroundSeconds: number };
  /** The outside world; a member left out keeps its default. */
  seams: Partial<Seams>;
  /**
   * The error context: each member defaults to `limits.context`, `enabled` to `true`; a value that
   * is not a finite number of 0 or more keeps its default; `bytes` and `nodes` are clamped to
   * `limits.context.maxBytes` and `maxNodes`.
   */
  context?: Partial<ContextSettings>;
};

/**
 * The config with every transport member, every seam and every context bound filled in: what
 * `settings(config)` gives.
 */
export type Settings = {
  /** Every transport member, clamped to the protocol limits. */
  transport: TransportSettings;
  /** Every seam. */
  seams: Seams;
  /** Every context bound, clamped to the protocol ceilings. */
  context: ContextSettings;
};

/**
 * Where the game time comes from: a verified server sample, the tick counter since one, or the
 * device clock.
 *
 * @example
 * const source: ClockSource = "server";
 */
export type ClockSource = "server" | "counter" | "device";

/**
 * The open session: its random id, the player id, the ticks at its start and those spent in the
 * background, the sampling and whether this player is kept at it. Its seconds in the foreground at
 * tick `x` are `max(0, x - startedTicks - awayTicks) / 1000`, rounded to milliseconds.
 */
export type SessionState = {
  /** Random id that lives one session. */
  id: string;
  /** The player id from `identity`. */
  player: string;
  /** `seams.ticks()` at the start; record `t` counts from here. */
  startedTicks: number;
  /** Milliseconds of tick time spent in the background, summed over the backgrounds that resumed. */
  awayTicks: number;
  /** `seams.now()` at the start: the `t` of the context's log entries counts from here. */
  startedAt: number;
  /** `control.sample` at the start. */
  sample: number;
  /** `keptAt(player, sample)`: a session left out records and sends nothing. */
  kept: boolean;
  /** `session.start` is in the buffer: at the first `flow:rest`, or at once after a background. */
  announced: boolean;
  /** The session is in the background. */
  background: boolean;
  /** An error nobody caught was seen in the session. */
  error: boolean;
};

/**
 * The frames and slow frames of one screen.
 */
export type ScreenCount = {
  /** Frames drawn on the screen. */
  frames: number;
  /** Of them, frames slower than two frame budgets. */
  slow: number;
};

/**
 * Frame counts of the session, in total and per screen (the current flow node).
 */
export type PerfState = {
  /** Frames in the foreground. */
  frames: number;
  /** Frames slower than two frame budgets (33.4 ms). */
  slow: number;
  /** Seconds in the foreground. */
  seconds: number;
  /** Per screen: its frames and slow frames. */
  screens: Map<string, ScreenCount>;
  /** The entry of the current screen, looked up once per change of screen, not per frame. */
  current: ScreenCount | undefined;
};

/**
 * One unsent packet: the body text as packed, the day it was made, its bytes and the device time of
 * its packing. A send adds `held`, the seconds since `at`, to the text it signs and posts; the
 * entry itself never changes, so a retry works `held` out again.
 *
 * @example
 * const queued: QueuedPacket = { day: "2026-12-05", body: '{"packet":"p-1"}', bytes: 16, at: 1_796_472_000_000 };
 */
export type QueuedPacket = {
  /** The day the packet was made, `YYYY-MM-DD`. */
  day: string;
  /** The packet as the JSON text it was packed to, without `held`. */
  body: string;
  /** The UTF-8 bytes of `body`, counted once; absent in a queue an older install stored. */
  bytes?: number;
  /** `seams.now()` when the packet was packed, ms; absent in a queue an older install stored. */
  at?: number;
};

/**
 * The network side of the transport, remembered across starts under `control` and `last`.
 */
export type NetworkState = {
  /** The first `flow:rest` came: the network may be used. */
  open: boolean;
  /** No more sends this start: a failed send, a `429` or a pause of earlier starts. */
  held: boolean;
  /** No call before this wall-clock moment: `quietHours` of a `429`, or a day after a `404`. */
  quietUntil: number;
  /** The pause after failed sends, in starts: its length (0, 1, 2, 4, 8) and the starts left. */
  pause: { length: number; left: number };
  /** The last active day and the packets sent on it. */
  last: { day: string; sent: number };
};

/**
 * The stored request to delete a player's data, under the key `forget`. Its pause and quiet time
 * are its own: they survive a restart and never move the packets'.
 *
 * @example
 * const request: ForgetRequest = {
 *   id: "Qm3x0c1bq7yJfT2aV9dKzA", since: "2026-12-05", pause: { length: 0, left: 0 }, quietUntil: 0
 * };
 */
export type ForgetRequest = {
  /** The player id whose history is to be deleted. */
  id: string;
  /** The day the game asked, `YYYY-MM-DD`. */
  since: string;
  /** The pause after failed sends, in starts: its length (0, 1, 2, 4, 8) and the starts left. */
  pause: { length: number; left: number };
  /** No call before this wall-clock moment: `quietHours` of an answer, an hour after a `429`, a day after a `404`. */
  quietUntil: number;
};

/**
 * The last verified server time: the source, the server's moment and the ticks it was taken at.
 */
export type ClockState = {
  /** Where the game time comes from now. */
  source: ClockSource;
  /** The server's moment of the sample, ms since the epoch. */
  serverNow: number;
  /** `seams.ticks()` when the sample was taken. */
  atTicks: number;
};

/**
 * The slice of the plugin root (`lifecycle.ts`, `fuse.ts`, `store.ts`): the switches, the screen,
 * the disposers and the loss counts, in total and by reason. A module folder changes `on`,
 * `consent`, `dropped` and `lost` only through `setOn`, `setConsent` and `drop` of `state.ts`.
 *
 * @example
 * const core: CoreSlice = {
 *   on: true, started: true, consent: true, screen: "board", disposers: [],
 *   dropped: 3, lost: { "records.buffer": 2, "fields.removed": 1 }
 * };
 */
export type CoreSlice = {
  /** `false`: no project, fuse blown, consent off, or `control.collect` false. */
  on: boolean;
  /** `onStart` ran with a project: the hooks and the API do their work. */
  started: boolean;
  /** The player's analytics switch, read from the save at `schema.consent`. */
  consent: boolean;
  /** The current flow node, the `screen` of errors, of `session.end` and of the session note. */
  screen: string;
  /** Everything `onStart` registered, for `onStop`. */
  disposers: (() => void)[];
  /**
   * Every loss counted since this start, all reasons together: what `status().dropped` returns.
   * Counts carried from an earlier start are not in it.
   */
  dropped: number;
  /**
   * The same losses by reason, never `other`: a reason with no loss has no key, and the values
   * always add up to `dropped`.
   */
  lost: LossCounts;
};

/**
 * The slice of `identity/`: the player id of this run.
 *
 * @example
 * const identity: IdentitySlice = { player: "Qm3x0c1bq7yJfT2aV9dKzA" };
 */
export type IdentitySlice = {
  /** The player id of this run, once `identity` made or read it. */
  player: string | undefined;
};

/**
 * The slice of `guard/`: the caught failures, the names already logged and the plugin's own errors.
 *
 * @example
 * const guard: GuardSlice = { failures: 0, warned: new Set(), own: new WeakSet() };
 */
export type GuardSlice = {
  /** Caught failures this session; 3 blow the fuse. */
  failures: number;
  /** Names `guard` already logged a failure for. */
  warned: Set<string>;
  /** Errors the plugin itself threw: the error listeners never report them as the game's. */
  own: WeakSet<object>;
};

/**
 * The `log.unknown` records of one session per event: `""` counts the entries with no usable event.
 * A count belongs to its session: the first entry of a new session starts the counts again.
 *
 * @example
 * const counts: UnknownLogCounts = { session: "s-91c2", counts: new Map([["assets: texture is not loaded yet", 5]]) };
 */
export type UnknownLogCounts = {
  /** The id of the session the counts belong to, `""` before the first entry. */
  session: string;
  /** Event -> its records this session; at most `unknownLogEvents` events besides `""`. */
  counts: Map<string, number>;
};

/**
 * The slice of `records/`: the buffer, the values last seen at the watched save paths and the
 * counts of the unknown log entries of the session.
 *
 * @example
 * const records: RecordsSlice = { buffer: [], watched: new Map(), unknownLogs: { session: "", counts: new Map() } };
 */
export type RecordsSlice = {
  /** Records of the session not yet in a packet, at most `transport.records`. */
  buffer: PacketRecord[];
  /** The last values seen at the save paths of the schema (currencies, progress, consent). */
  watched: Map<string, unknown>;
  /** The `log.unknown` records of the session per event, for the cap of 5 an event. */
  unknownLogs: UnknownLogCounts;
};

/**
 * The slice of `sessions/`: the open session, the moment of the background, by the tick counter
 * and by the device clock, the state text built at that background, and whether a session of this
 * run began in the background.
 *
 * @example
 * const sessions: SessionsSlice = {
 *   session: undefined, backgroundAt: undefined, backgroundNow: undefined, backgroundState: undefined,
 *   launchedAway: false
 * };
 */
export type SessionsSlice = {
  /** The open session, if any. */
  session: SessionState | undefined;
  /** `seams.ticks()` when the app went to the background, or when a session began in it. */
  backgroundAt: number | undefined;
  /**
   * `seams.now()` at the same moment as `backgroundAt`: a resume takes the larger of the two
   * differences, so a tick counter that stood still while the phone slept cannot keep a session.
   */
  backgroundNow: number | undefined;
  /**
   * The state text the game's function gave at the current background, kept while the session is
   * in it: every write of the note in that background and an end in it carry it without a second
   * call. Cleared at the top of a background, at a resume, at an end and at a discard.
   */
  backgroundState: string | undefined;
  /**
   * A session of this run began while the engine's pause reasons held `"background"`. Never cleared
   * in the run: while `true`, `session.start` carries no `firstScreenMs`, which would hold the wait.
   */
  launchedAway: boolean;
};

/**
 * What `errors/gpu.ts`, its one writer, knows of a lost GPU in this run: a loss waiting for its
 * restore, and a loss an earlier run left waiting for its late record with what is known of its
 * outcome.
 *
 * @example
 * const gpu: GpuSlice = {
 *   open: false,
 *   before: true,
 *   reloaded: false,
 *   lossId: "1796884910031-1",
 *   pending: undefined
 * };
 */
export type GpuSlice = {
  /** A `device-lost` push of this run waits for its pop; its note is stored. */
  open: boolean;
  /** This start found the note of a loss an earlier run left; its record is not written yet. */
  before: boolean;
  /**
   * The engine's `renderer:gpu-lost-before` with `reloaded: true` was seen for that loss, at this
   * start or, kept in the note, at an earlier one.
   */
  reloaded: boolean;
  /**
   * The engine's key of that loss, as its note kept it: only the engine's entry with the same key
   * is its outcome. `undefined` when the note has none: any entry of a reload is taken.
   */
  lossId: string | undefined;
  /**
   * The key in the engine's line of the newest loss of this run, in memory only, until its push
   * stores it or the loss ends: the line may come before the `lifecycle:changed` hook.
   */
  pending: string | undefined;
};

/**
 * The slice of `errors/`: the distinct errors of the session, the type of the last one, whether
 * the context is off for the rest of the session, and the lost GPU of this run.
 *
 * @example
 * const errors: ErrorsSlice = {
 *   session: "s1",
 *   errors: new Map([["TypeError|x|at a", 2]]),
 *   lastError: "TypeError",
 *   contextOff: false,
 *   gpu: { open: false, before: false, reloaded: false, lossId: undefined, pending: undefined }
 * };
 */
export type ErrorsSlice = {
  /** The session the keys and `contextOff` belong to, `""` before the first error. */
  session: string;
  /** Distinct error keys this session and how often each came, at most 10 keys. */
  errors: Map<string, number>;
  /** The type of the last error, for the support link. */
  lastError: string;
  /** The context build threw once this session: errors are sent without a context. */
  contextOff: boolean;
  /** A lost GPU of this run and of the run before. */
  gpu: GpuSlice;
};

/**
 * The slice of `perf/`: the frame counts.
 *
 * @example
 * const perf: PerfSlice = { perf: { frames: 0, slow: 0, seconds: 0, screens: new Map(), current: undefined } };
 */
export type PerfSlice = {
  /** Frame counts. */
  perf: PerfState;
};

/**
 * The slice of `transport/`: the server's word, the queue, the network, the one request on its way,
 * the part of the losses already reported, the losses an earlier start left unreported and the text
 * the key `losses` holds.
 *
 * @example
 * const transport: TransportSlice = {
 *   control: { collect: true, sample: 1, only: null, off: [], quietHours: 0 },
 *   queue: [],
 *   network: { open: false, held: false, quietUntil: 0, pause: { length: 0, left: 0 }, last: { day: "", sent: 0 } },
 *   sending: false,
 *   reported: 2,
 *   reportedBy: { "records.unknown": 2 },
 *   carried: { "records.buffer": 4 },
 *   savedLosses: "",
 *   from: undefined
 * };
 */
export type TransportSlice = {
  /** The server's last word, remembered across starts. */
  control: Control;
  /** The `from` block of the packets, read at the first pack of a start. */
  from: PacketFrom | undefined;
  /** Unsent packets, oldest first, as stored under `queue`. */
  queue: QueuedPacket[];
  /** The network side of the transport. */
  network: NetworkState;
  /** One request at a time, a packet or the forget request. */
  sending: boolean;
  /** The part of `core.dropped` already reported in a packet. */
  reported: number;
  /** The part of `core.lost` already reported in a packet, by reason; it adds up to `reported`. */
  reportedBy: LossCounts;
  /**
   * What an earlier start counted and did not report, read from the key `losses` at the load: part
   * of the next packet, not of `core.dropped`.
   */
  carried: LossCounts;
  /** The JSON text of the unreported counts as the key `losses` holds them; `""` while it has none. */
  savedLosses: string;
};

/**
 * The slice of `clock/`: the last verified server time and whether the time endpoint was asked.
 *
 * @example
 * const clock: ClockSlice = { clock: { source: "server", serverNow: 1_796_472_000_000, atTicks: 1000 }, timeAsked: true };
 */
export type ClockSlice = {
  /** The last verified server time, if any. */
  clock: ClockState | undefined;
  /** The time endpoint was asked this start: it is asked once. */
  timeAsked: boolean;
};

/**
 * The slice of `forget/` and of the root `request.ts`: the pending request to delete the player's
 * data and whether it is held this start.
 *
 * @example
 * const forget: ForgetSlice = { forget: undefined, forgetHeld: false };
 */
export type ForgetSlice = {
  /** The request to delete the player's data, until the server took it or it ended. */
  forget: ForgetRequest | undefined;
  /** No more forget sends this start: a failed send, a quiet answer or a pause of earlier starts. */
  forgetHeld: boolean;
};

/**
 * What the plugin keeps in memory, one per app: one slice per owner. A module folder writes only
 * its own slice and reads any; a write across owners goes through the owning module's API or
 * through `setOn`, `drop` and `setConsent` of `state.ts`. `onStop` gets a teardown context, so every
 * disposer is kept here.
 *
 * @example
 * const state = createState();
 * state.core.dropped; // 0
 */
export type State = {
  /** The plugin root's switches, screen, disposers and loss count. */
  core: CoreSlice;
  /** The player id. */
  identity: IdentitySlice;
  /** The fuse and the logged failures. */
  guard: GuardSlice;
  /** The buffer and the watched save values. */
  records: RecordsSlice;
  /** The open session and its moments. */
  sessions: SessionsSlice;
  /** The game's errors this session. */
  errors: ErrorsSlice;
  /** Frame counts. */
  perf: PerfSlice;
  /** Packets, the queue and the network. */
  transport: TransportSlice;
  /** The verified server time. */
  clock: ClockSlice;
  /** The request to delete the player's data. */
  forget: ForgetSlice;
};

/**
 * The fields of one record as a game hands them in: numbers, booleans and strings from the schema's
 * lists.
 *
 * @example
 * const fields: TrackFields = { rarity: "rare", fresh: true };
 */
export type TrackFields = { [field: string]: string | number | boolean };

/**
 * One game event in its plain form, for `app.analytics.track` and the effect `analytics.track`.
 * `track.record(...)` builds it typed from the schema.
 *
 * @example
 * const input: TrackInput = { name: "album.packOpened", fields: { rarity: "rare", fresh: true } };
 */
export type TrackInput = {
  /** A record name of the schema. */
  name: string;
  /** Its fields. */
  fields: TrackFields;
};

/**
 * The descriptor of the effect `analytics.track`: started with `fx.start`, never awaited. A fast
 * walk does not run it (D9) and the effect resolves nothing.
 *
 * @example
 * fx.start(track("album.packOpened", { rarity: "rare", fresh: true }));
 */
export type TrackDescriptor = Flow.Descriptor<undefined>;

/**
 * The value type of a field kind: `number`, `boolean`, or a value of the kind's list.
 *
 * @example
 * const rarity: FieldValueOf<readonly ["common", "rare"]> = "rare";
 */
export type FieldValueOf<K> = K extends "number"
  ? number
  : K extends "boolean"
    ? boolean
    : K extends readonly (infer V extends string)[]
      ? V
      : never;

/**
 * The free events of a schema input: name -> field kinds, or none.
 *
 * @example
 * type Events = EventsOf<{ version: "1-0-0"; events: { "album.packOpened": { fresh: "boolean" } } }>;
 */
export type EventsOf<S> = S extends {
  readonly events: infer E extends Record<string, Record<string, FieldKind>>;
}
  ? E
  : Record<never, never>;

/**
 * The fields of a free event, each typed by its kind.
 *
 * @example
 * const fields: EventFields<{ fresh: "boolean" }> = { fresh: true };
 */
export type EventFields<F> = { [Field in keyof F]: FieldValueOf<F[Field]> };

/**
 * The progress tracks of a schema input: track -> its steps.
 *
 * @example
 * type Tracks = ProgressOf<{ version: "1-0-0"; progress: { tutorial: { steps: readonly ["talk"] } } }>;
 */
export type ProgressOf<S> = S extends {
  readonly progress: infer P extends Record<string, { readonly steps: readonly string[] }>;
}
  ? P
  : Record<never, never>;

/**
 * The steps of one progress track.
 *
 * @example
 * const step: StepOf<{ tutorial: { steps: readonly ["talk", "merge"] } }, "tutorial"> = "talk";
 */
export type StepOf<P, T extends keyof P> = P[T] extends { readonly steps: readonly (infer V)[] }
  ? V
  : never;

/**
 * The currencies of a schema input.
 *
 * @example
 * const currency: CurrencyOf<{ version: "1-0-0"; economy: { crystals: readonly ["crystals"] } }> = "crystals";
 */
export type CurrencyOf<S> = S extends { readonly economy: infer E extends Record<string, unknown> }
  ? keyof E & string
  : never;

/**
 * The offers of a schema input.
 *
 * @example
 * const offer: OfferOf<{ version: "1-0-0"; offers: readonly ["starter"] }> = "starter";
 */
export type OfferOf<S> = S extends { readonly offers: readonly (infer V extends string)[] }
  ? V
  : never;

/**
 * The products of a schema input.
 *
 * @example
 * const product: ProductOf<{ version: "1-0-0"; products: readonly ["crystals.small"] }> = "crystals.small";
 */
export type ProductOf<S> = S extends { readonly products: readonly (infer V extends string)[] }
  ? V
  : never;

/**
 * The places of a schema input: the values of `where`, and `"other"`.
 *
 * @example
 * const place: PlaceOf<{ version: "1-0-0"; where: { "shop/buyDeal": "shop.deal" } }> = "shop.deal";
 */
export type PlaceOf<S> = S extends { readonly where: infer W extends Record<string, string> }
  ? W[keyof W] | "other"
  : "other";

/**
 * The creators of `trackOf`, each typed from the schema. `Result` is the effect descriptor for a
 * node, or the plain `TrackInput` for `track.record`.
 *
 * @example
 * fx.start(track.blocked("energy", "board.generator"));
 */
export type TrackCreators<S extends SchemaInput, Result> = {
  /**
   * A free event of the schema with its fields. A wrong name or value does not compile.
   *
   * @param name - The event name.
   * @param fields - Its fields.
   * @returns The descriptor or the input.
   * @example
   * fx.start(track("album.packOpened", { rarity: "rare", fresh: true }));
   */
  <Name extends keyof EventsOf<S> & string>(
    name: Name,
    fields: EventFields<EventsOf<S>[Name]>
  ): Result;
  /**
   * A step of a progress track: `progress.start`, `progress.complete` or `progress.fail`.
   *
   * @param track - The track.
   * @param step - One of its steps.
   * @param event - What happened on the step.
   * @returns The descriptor or the input.
   * @example
   * fx.start(track.progress("tutorial", "talk", "complete"));
   */
  progress<T extends keyof ProgressOf<S> & string>(
    track: T,
    step: StepOf<ProgressOf<S>, T>,
    event: "start" | "complete" | "fail"
  ): Result;
  /**
   * An offer was shown, opened or closed; `where` defaults to `"other"`.
   *
   * @param offer - The offer.
   * @param event - What happened to it.
   * @param where - A place of the schema.
   * @returns The descriptor or the input.
   * @example
   * fx.start(track.offer("starter", "shown", "shop.deal"));
   */
  offer(offer: OfferOf<S>, event: "shown" | "opened" | "closed", where?: PlaceOf<S>): Result;
  /**
   * A purchase started, done, failed or cancelled; `reason` is an identifier, `offer` the offer
   * it was started from (absent for the plain shop).
   *
   * @param product - The product.
   * @param event - What happened to the purchase.
   * @param reason - Why, as an identifier.
   * @param offer - The offer the purchase was started from.
   * @returns The descriptor or the input.
   * @example
   * fx.start(track.purchase("crystals.small", "failed", "cancelled-by-store"));
   */
  purchase(
    product: ProductOf<S>,
    event: "started" | "done" | "failed" | "cancelled",
    reason?: string,
    offer?: OfferOf<S>
  ): Result;
  /**
   * `economy.blocked`: the player lacked a currency; sum 0, `where` optional.
   *
   * @param currency - The currency.
   * @param where - A place of the schema.
   * @returns The descriptor or the input.
   * @example
   * fx.start(track.blocked("energy", "board.generator"));
   */
  blocked(currency: CurrencyOf<S>, where?: PlaceOf<S>): Result;
};

/**
 * What `trackOf(schema)` returns: the creators of effect descriptors for nodes, and `record`, the
 * same creators returning the plain `TrackInput` for plugin code.
 *
 * @example
 * const track = trackOf(schema);
 * ctx.require(analyticsPlugin).track(track.record("album.packOpened", { rarity: "rare", fresh: true }));
 */
export type Track<S extends SchemaInput> = TrackCreators<S, TrackDescriptor> & {
  /** The same creators, returning the plain `TrackInput`. */
  record: TrackCreators<S, TrackInput>;
};

/**
 * What the collector is doing, for a settings screen, the editor and tests.
 *
 * @example
 * const status: Status = { collecting: true, fuse: false, queued: 1, dropped: 0, clock: "server", player: "Qm3x0c1bq7yJfT2aV9dKzA", forget: "none" };
 */
export type Status = {
  /** The collector is on. */
  collecting: boolean;
  /** Three caught failures blew the fuse for this session. */
  fuse: boolean;
  /** Packets waiting on the phone. */
  queued: number;
  /** Records and packets lost this session. */
  dropped: number;
  /** Where the game time comes from. */
  clock: ClockSource;
  /** The player id, `null` while collection never was on. */
  player: string | null;
  /** `"pending"` while a request to delete the player's data waits for the server. */
  forget: "none" | "pending";
};

/**
 * A store purchase to ask the server about. The proof is not stored and not logged.
 *
 * @example
 * const input: ReceiptInput = { store: "apple", product: "crystals.small", purchase: "2000000123", proof: "MIIT…" };
 */
export type ReceiptInput = {
  /** The store that sold it. */
  store: "apple" | "google";
  /** The product id. */
  product: string;
  /** The store's purchase id; the event carries it back. */
  purchase: string;
  /** The store's receipt or token. */
  proof: string;
};

/**
 * Payload of `analytics:time`: a verified sample or a change of the time source.
 *
 * @example
 * const event: TimeEvent = { now: 1_796_472_000_000, source: "server" };
 */
export type TimeEvent = {
  /** The game time, ms since the epoch. */
  now: number;
  /** Where it comes from. */
  source: ClockSource;
};

/**
 * Payload of `analytics:receipt`: the server's verdict on one `receipts.check`.
 *
 * @example
 * const event: ReceiptEvent = { purchase: "2000000123", verdict: "valid" };
 */
export type ReceiptEvent = {
  /** The purchase id of the call. */
  purchase: string;
  /** `"unverified"` on anything but a `200`, on a timeout, a blown fuse or no project. */
  verdict: "valid" | "duplicate" | "invalid" | "unverified";
};

/**
 * Payload of `analytics:forgotten`: how one request to delete the player's data ended. `id` comes
 * only with `"refused"`, so a game can show it for a letter to support.
 *
 * @example
 * const event: ForgottenEvent = { taken: false, reason: "refused", id: "Qm3x0c1bq7yJfT2aV9dKzA" };
 */
export type ForgottenEvent = {
  /** The server took the request: the history of the id is deleted there. */
  taken: boolean;
  /** Why it did not end as taken. */
  reason?: "no-id" | "storage" | "no-project" | "dev" | "pending" | "refused" | "expired";
  /** The refused id, only with `"refused"`. */
  id?: string;
};

/**
 * The events of the plugin.
 *
 * @example
 * hooks: ctx => ({ "analytics:receipt": ({ purchase, verdict }) => ctx.log.info("receipt", { purchase, verdict }) })
 */
export type Events = {
  /** A verified time sample or a change of the time source. */
  "analytics:time": TimeEvent;
  /** The server's verdict on a store purchase. */
  "analytics:receipt": ReceiptEvent;
  /** How a request to delete the player's data ended. */
  "analytics:forgotten": ForgottenEvent;
};

/**
 * `app.analytics.receipts`.
 *
 * @example
 * app.analytics.receipts.check({ store: "google", product: "crystals.small", purchase: id, proof });
 */
export type ReceiptsApi = {
  /**
   * Asks the server about a store purchase, after the first `flow:rest`. The answer comes as the
   * event `analytics:receipt`, exactly once per call: `"unverified"` on anything but a `200`, on a
   * timeout, before the first rest, in a quiet period of the server, when the fuse is blown or the
   * project is not set. Sent whatever the player's analytics switch says. Never touches the
   * purchase; the proof is not stored and not logged.
   *
   * @param input - The store, the product, the purchase id and the proof.
   * @example
   * ```ts
   * // The store delivered; the shop grants first and asks the server on the side.
   * app.analytics.receipts.check({ store: "apple", product: "crystals.small", purchase: "2000000123", proof });
   * // later: analytics:receipt { purchase: "2000000123", verdict: "valid" }
   * ```
   */
  check(input: ReceiptInput): void;
};

/**
 * `app.analytics.support`.
 *
 * @example
 * const link = app.analytics.support.mailto();
 */
export type SupportApi = {
  /**
   * A `mailto:` link to the schema's support address with the technical block in the body: game
   * version and build, platform and OS, device, this session's id, the player id and the last
   * error's type. Records `support.opened`. `""` when the schema has no `support`.
   *
   * @returns The link, or `""`.
   * @example
   * ```ts
   * // The settings screen's "Write to us" button; opening the link is the game's job.
   * const link = app.analytics.support.mailto(); // "mailto:help@kitto.studio?subject=…&body=…"
   * if (link !== "") openLink(link);
   * ```
   */
  mailto(): string;
};

/**
 * `app.analytics`: no method throws, none returns a promise, none waits on the network.
 *
 * @example
 * app.analytics.flush();
 */
export type Api = {
  /**
   * Records one game event. Never throws, returns at once. A name or field the schema does not
   * know is dropped and counted in `dropped`.
   *
   * @param input - The event, best built with `track.record(...)` of `trackOf(schema)`.
   * @example
   * ```ts
   * // A game plugin records an event outside a node.
   * ctx.require(analyticsPlugin).track(track.record("album.packOpened", { rarity: "rare", fresh: true }));
   * ```
   */
  track(input: TrackInput): void;
  /**
   * Asks for the current session's records to be packed and sent soon. Never waits.
   *
   * @example
   * ```ts
   * // The player opened the settings screen: a good moment to send what waits.
   * app.analytics.flush(); // returns at once; nothing is sent before the first flow:rest
   * ```
   */
  flush(): void;
  /**
   * What the collector is doing, for a settings screen, the editor and tests.
   *
   * @returns The collector's status.
   * @example
   * ```ts
   * // A settings screen shows the player id so a player can ask for their data.
   * const { collecting, player } = app.analytics.status(); // player is null while consent is off
   * ```
   */
  status(): Status;
  /**
   * Purchase receipts, checked by the server.
   *
   * @example
   * ```ts
   * app.analytics.receipts.check({ store: "apple", product: "crystals.small", purchase: "2000000123", proof });
   * ```
   */
  receipts: ReceiptsApi;
  /**
   * The support link.
   *
   * @example
   * ```ts
   * const link = app.analytics.support.mailto(); // "" without schema.support
   * ```
   */
  support: SupportApi;
  /**
   * Asks for the history of the current player id to be deleted: on the phone at once, on the
   * server as soon as it can be. Never throws, returns at once, waits for nothing. The call
   * empties the buffer, the queue and the trail, ends the open session without a record, removes
   * the stored player id and, when the plugin has started and the player's analytics switch is on,
   * begins a new session under a new id. The request is kept on the phone and sent after the first
   * `flow:rest` whatever the switch and `control.collect` say, one request at a time with packets,
   * with its own pause and quiet time; it survives a restart. How it ends comes as exactly one
   * `analytics:forgotten` event: `{ taken: true }` when the server took it, `{ taken: false, reason }`
   * when it cannot go on (`"no-id"`, `"no-project"`, `"storage"`, `"dev"`, `"pending"`, `"refused"`
   * with the `id`, `"expired"` after more than 13 months). It does not write the game's consent
   * value: a game that wants "delete and stop" sets its switch to off and calls `forget()`, in
   * either order. A call while a request is pending changes nothing and emits `"pending"`; with
   * the switch left on a new id exists by then, and its history is deleted by a call made after the
   * first request is answered. `status().forget` is `"pending"` meanwhile.
   *
   * @example
   * ```ts
   * // The settings screen's "Delete my data" button; the save's analytics switch is already off.
   * app.analytics.forget(); // returns at once; the server is asked after the next flow:rest
   * // later: analytics:forgotten { taken: true }
   * ```
   */
  forget(): void;
};

/**
 * The hooks the plugin registers on the host's events.
 */
export type GameHooks = {
  /** The save was loaded, restored or rolled back: the session starts, the watched values resync. */
  "model:committed": (event: Model.Events["model:committed"]) => void;
  /** Economy, progress by save path, and the consent switch. */
  "flow:edge": (event: Flow.Events["flow:edge"]) => void;
  /** The first rest opens the network; later rests try `send` when something waits. */
  "flow:rest": (event: Flow.Events["flow:rest"]) => void;
  /** Records `error.flow`. */
  "flow:error": (event: Flow.Events["flow:error"]) => void;
  /**
   * Background, resume and the 30 s rule; a lost GPU (`device-lost`): the push leaves a note, the
   * pop records `error.gpu-lost`, handled.
   */
  "lifecycle:changed": (event: Lifecycle.Events["lifecycle:changed"]) => void;
};

/**
 * What the modules read of the kernel context: the own config, state and events, the log, the env,
 * `require` and `has`. The engine exports no name for the whole context; its plugins compose it from
 * `PluginCtx` the same way.
 */
export type GameContext = PluginCtx<Config, State, Events> & {
  /** The app's global config. */
  readonly global: object;
  /** `ctx.log` of `@moku-labs/common`. */
  readonly log: LogApi;
  /** `ctx.env` of `@moku-labs/common`. */
  readonly env: EnvApi;
  /** `ctx.require`, typed as the engine types it for its own plugins. */
  readonly require: Flow.KernelSlice["require"];
  /** `ctx.has`: whether a plugin is in the app. */
  readonly has: (name: string) => boolean;
};

/**
 * The teardown context of `onStop`: own config and state, no log, no emit, no require.
 */
export type GameTeardownContext = {
  /** The app's global config. */
  readonly global: object;
  /** The own config. */
  readonly config: Readonly<Config>;
  /** The own state. */
  state: State;
};

/**
 * What every module reads: the config, the state, the filled-in seams and transport, the log
 * (absent in `onStop`) and the full context for reads of other plugins (absent in `onStop`).
 */
export type Scope = {
  /** The own config. */
  readonly config: Readonly<Config>;
  /** The own state. */
  readonly state: State;
  /** Every seam, filled in by `settings`. */
  readonly seams: Seams;
  /** Every transport member, clamped by `settings`. */
  readonly transport: TransportSettings;
  /** Every context bound, clamped by `settings`. */
  readonly context: ContextSettings;
  /** `ctx.log`; `undefined` in `onStop`. */
  readonly log: LogApi | undefined;
  /** The plugin context, for `require`, `has` and `env`; `undefined` in `onStop`. */
  readonly host: GameContext | undefined;
};

/**
 * @file game plugin — the contracts of the modules the kit builds: what each module offers to the
 * others. They live at the root, with the state and the scope, because module directories do not
 * import from each other (spec 15, §2.5): a module that uses another reads its type from here.
 */
import type { LogEntry } from "@moku-labs/common/browser";
import type { Flow } from "@moku-labs/game";
import type { FieldValue, PacketRecord, Severity, SignedTime } from "../../protocol";
import type { ErrorContext } from "../../protocol/context";
import type { ClockSource, GameHooks, TrackInput } from "./types";

/**
 * The guard module.
 */
export type GuardApi = {
  /**
   * Wraps `fn` in `try`/`catch`: a caught error adds one to `failures` and one loss under
   * `failures.guard`, is logged
   * once per `name` with `ctx.log.warn` (type and message only), and at 3 switches the collector
   * off and runs the disposers. A promise `fn` returns gets the same `catch`. After the fuse the
   * wrapped function returns `undefined` at once.
   */
  wrap<Inputs extends unknown[], Result>(
    name: string,
    fn: (...values: Inputs) => Result
  ): (...values: Inputs) => Result | undefined;
  /** Runs a read even after the fuse; a throw is counted and gives the fallback. */
  read<Result>(name: string, fn: () => Result, fallback: () => Result): Result;
  /** Counts one caught failure under `name`, as a throw inside `wrap` would. */
  fail(name: string, error: unknown): void;
};

/**
 * The records module.
 */
export type RecordsApi = {
  /**
   * Adds one record to the buffer, or drops it and counts it: `records.off` when the collector is
   * off or no session is open (whatever the name), `records.unknown` when the name is not in
   * `schema.names`, `records.off` when its family is in `control.off` or `control.only` is set and
   * does not match. Fields the schema does not list or of the wrong type are removed and counted
   * under `fields.removed`. A full buffer drops its oldest record that is neither an error nor a
   * session record, under `records.buffer`. A session left out by sampling records nothing and
   * counts nothing.
   */
  add(name: string, sev: Severity, by: string, fields: { [field: string]: FieldValue }): void;
  /**
   * Whether `add` would take a record of this name now, a full buffer apart: the collector is on,
   * the session is kept by sampling, the name is in `schema.names` and `control` lets it through.
   * Asks, changes nothing and counts nothing: a caller asks it before it builds an expensive field.
   */
  accepts(name: string): boolean;
  /**
   * `add`, and the record goes to the front of the buffer when it was taken without making room: a
   * `session.start` written late still comes first in its packet.
   */
  addFirst(name: string, sev: Severity, by: string, fields: { [field: string]: FieldValue }): void;
  /**
   * Adds a record the game said with `track`: a free event or one of the four game families. A
   * name that resolves to neither counts `records.unknown` at once, in any state of the collector;
   * a name that resolves follows `add`.
   */
  track(input: TrackInput): void;
  /**
   * The fields a record of this name would keep, cleaned as `add` cleans them, with no record, no
   * drop and no count: the `data` of a log entry in an error context. `undefined` when the schema
   * does not know the name.
   */
  fieldsOf(
    name: string,
    fields: { [field: string]: FieldValue }
  ): { [field: string]: FieldValue } | undefined;
  /** Hands over every record of the buffer and leaves it empty: `transport` packs them. */
  take(): PacketRecord[];
  /** Empties the buffer: consent was switched off. */
  clear(): void;
};

/**
 * The identity module.
 */
export type IdentityApi = {
  /**
   * The player id: the stored one while it is younger than 13 months, else a new one from
   * `seams.random`, written with the current month. When storage fails the id lives for the session
   * only; a `seams.random` result that does not match the pattern is one caught failure and gives
   * `undefined`.
   */
  player(): string | undefined;
  /** Removes the player id: its key first, then the id of this run. */
  remove(): void;
};

/**
 * The perf module.
 */
export type PerfApi = {
  /** Registers the frame callback on `time.onFrame` and returns its remover. */
  listen(): () => void;
  /**
   * The current flow node changed: the per-screen entry is looked up once here, not per frame. An
   * empty node is no screen: its frames count only in the totals.
   */
  screen(node: string): void;
  /** Counts one frame of `delta` milliseconds; never throws, allocates nothing. */
  frame(time: { readonly delta: number }): void;
  /**
   * Records `perf.summary` (`fps`, `slowShare`, `textureMb` when the renderer is in the app) and
   * `perf.slow-screen` for the screen with the highest slow share above 0.1, then starts the counts
   * again. Nothing without a frame.
   */
  summary(): void;
};

/**
 * The clock module.
 */
export type ClockApi = {
  /** Checks the signed time of an ingest answer and, when it holds, takes it as the sample. */
  sample(time: SignedTime, nonce: string): void;
  /**
   * Asks the time endpoint once, after the first `flow:rest`, when no packet is on its way and no
   * sample came yet; never without a `timeKey`, which no answer could be checked against.
   */
  ask(): void;
  /** The game time: `serverNow + (ticks - atTicks)` with a sample, else the device clock. */
  now(): number;
  /** Where the game time comes from now. */
  source(): ClockSource;
  /**
   * Background: a server sample becomes `"counter"`. Resume: a sample whose tick counter went back
   * is dropped and the source is `"device"`. Each change of source is emitted.
   */
  changed: GameHooks["lifecycle:changed"];
};

/**
 * The transport module.
 */
export type TransportApi = {
  /**
   * Reads what earlier starts left: `control`, the quiet period, the pause, the day count, the loss
   * counts no packet reported (taken out of storage as they are read) and the queue (cut to its
   * limits, each packet cut counted under `packets.queue`). A pause of earlier failures holds the
   * network for this start.
   */
  load(): void;
  /**
   * Turns the buffer into a packet and puts it into the queue with the device time of the packing
   * (`at`). The packet's `droppedBy` carries every loss not reported yet, by reason, and `dropped`
   * its sum; the key is absent when nothing was lost. Over `packetBytes` less 24 bytes kept for
   * `held` it is cut until it fits, the field included: the error contexts reduced to `flow` and
   * `perf`, oldest error first; ordinary records, oldest first, each counted under `records.fit`;
   * the contexts removed, oldest first; stacks down to 500 characters, each counted under
   * `fields.removed`. Session records and the errors themselves are never cut; a packet that does
   * not fit after every cut counts its records under `records.fit` and is not queued. The
   * unreported counts are saved under `losses` at every pack, before the queue is written. The
   * `from` block is read at the first pack of a start.
   */
  pack(): void;
  /**
   * Sends the oldest queued packet when the network is open and nothing is on its way, with
   * `held`, the seconds since its packing, added to the text that is signed and posted. Without
   * `at`, with a device clock that went back, or for a body that is no packet, the body goes as it
   * was queued. The queued entry never changes.
   */
  send(): void;
  /** A `flow:rest`: the first one opens the network; later ones send when something waits. */
  rest(): void;
  /** `pack`, then `send`. */
  flush(): void;
  /**
   * Empties the queue and forgets the loss counts not reported yet, in memory and under `losses`:
   * consent was switched off, or the player asked to be forgotten. Counts nothing.
   */
  clear(): void;
  /** Packets waiting on the phone. */
  queued(): number;
};

/**
 * The status of a `session.end` record.
 */
export type EndStatus = "ok" | "exited" | "unhandled" | "crashed" | "abnormal";

/**
 * The sessions module.
 */
export type SessionsApi = {
  /**
   * Starts a session: a note left open first gets its `session.end` with the note's `screen`, `ago`
   * (the seconds since the note was last written; absent for a note without `at` or when the clock
   * went back) and, for a session killed in the background, its `seconds` and the note's `state`
   * when it is a state text that does not hold the new session's player id; then a random id, the player id from
   * `identity`, `sample` from `control.sample` and `kept` from `keptAt`. A session left out
   * records and sends nothing but still writes its note. No session while consent is off, the fuse
   * is blown or `control.collect` is false. A session that opens writes the late record of a lost
   * GPU the last run left (`GpuApi.settle`); a start that finds consent off forgets that loss and
   * its note (`GpuApi.discard`), while the other reasons keep the note. With the network open the
   * `session.start` is written at once and carries `state` from the game's function. While the
   * engine's pause reasons hold `"background"` the session begins in the background: the note says
   * so, and no `session.background` and no packet is added.
   */
  begin(): void;
  /**
   * Ends the open session with `session.end` of this status, the `screen` and `seconds`, its time
   * in the foreground: up to now, or up to the background when it ends in the background. An end in
   * the background carries the `state` built at that background; the game's function is never
   * called at an end.
   *
   * @param status - How the session ended.
   */
  end(status: EndStatus): void;
  /**
   * Forgets the open session without a record, a packet or a note write: consent went off or the
   * player's data is deleted.
   */
  discard(): void;
  /**
   * A `flow:rest`: the first one puts `session.start` with `firstScreenMs` and the `state` of the
   * game's function into the buffer. No `firstScreenMs` in a run that had a session begin in the
   * background.
   */
  rest(): void;
  /**
   * A packet is made before the first `flow:rest` (the engine emits none for the start node of
   * `run()`): `session.start`, without `firstScreenMs` and without `state`, goes first into the
   * buffer; the game's function is not called.
   */
  announce(): void;
  /**
   * Background → `session.background`, the note is written with the foreground seconds and a
   * flush asked; then, when the session's end would be taken, the game's function is called once
   * and its text is kept and written into the note as `state`. Resume within `backgroundSeconds` →
   * `session.resume`, the text is dropped and the time away leaves the
   * length; after it the old session ends `exited` with its seconds at the background, and a new
   * one starts. The time away is the larger of the tick and the device-clock differences (a clock
   * that went back counts as 0), so a tick counter that stood still while the phone slept cannot
   * keep a session going.
   */
  changed: GameHooks["lifecycle:changed"];
  /** An error nobody caught was seen: the note says so at once. */
  markError(): void;
};

/**
 * The record names of the errors module.
 */
export type ErrorName = "error.exception" | "error.rejection" | "error.flow" | "error.gpu-lost";

/**
 * The errors module.
 */
export type ErrorsApi = {
  /**
   * Records one error: keyed by type, message and first stack line; a new key past 10 is counted
   * in `dropped`. The first occurrence of a key carries the error context (`flowEvent` gives an
   * `error.flow` its `failed`, `rolledBackTo` and `retry`). Once the network is
   * open it asks for a flush. An error that was not handled marks the note, also when it is only
   * counted or dropped.
   */
  record(
    name: ErrorName,
    error: unknown,
    handled: boolean,
    flowEvent?: Flow.Events["flow:error"]
  ): void;
  /**
   * Records an exception that was caught and written to the log at level `error`: an
   * `error.exception` by `log`, `handled: true`, its type the log event, keyed, capped and
   * flushed as `record`; it does not mark the session. A value the plugin itself threw is not recorded when the entry holds the
   * value itself; the logger's copy of its message and stack cannot be told apart.
   *
   * @param event - The event of the log entry.
   * @param error - The exception as the entry's data holds it.
   */
  caught(event: string, error: unknown): void;
  /**
   * Records one error of an earlier run, found at this start: keyed and capped as `record`, with
   * the type, the message, the stack and `handled` only. No context and no screen, which would be
   * this run's; the note is not marked and no flush is asked, as the session had no error.
   */
  late(name: ErrorName, error: unknown, handled: boolean): void;
  /**
   * Adds the `error` and `unhandledrejection` listeners on the page when it has them.
   *
   * @returns The remover.
   */
  listen(): () => void;
};

/**
 * The lost-GPU module: one `error.gpu-lost` a loss, `handled` by its outcome, never at the loss.
 */
export type GpuApi = {
  /**
   * `lifecycle:changed`: the push of `"device-lost"` with collection on stores the note (one note:
   * a second push before the pop writes it again); with collection off it does nothing at all. The
   * pop records `error.gpu-lost`, handled, and removes it. Any other reason, and a pop with no push
   * of this run, does nothing.
   */
  changed: GameHooks["lifecycle:changed"];
  /**
   * At start: reads the note the last run left and keeps it until the late record is written; a
   * damaged one is removed with nothing more. A note read marks the late record, with the reload
   * the note kept, and the entries the log already holds are looked at.
   */
  load(): void;
  /**
   * A log entry. `renderer:gpu-lost`: its `lossId`, a string of 1 to 64 characters, goes into the
   * note of the open loss, or waits in memory for the push when the line came first; nothing is
   * stored while no loss is open. `renderer:gpu-lost-before` with `reloaded: true` while a
   * late record waits: marks the reload and writes it into the note, so a start that records
   * nothing keeps it; a note with a key takes only the entry with the same `lossId` and without
   * `restoreFailed: true`. Reads nothing else of an entry.
   */
  seen(entry: LogEntry): void;
  /**
   * Writes the late record when one is marked, then removes the note: handled when the reload was
   * seen, else unhandled (the game stayed paused and was closed). `sessions` calls it when a
   * session opens with collection on, after every plugin started.
   */
  settle(): void;
  /**
   * Removes the note and forgets the whole lost-GPU state of this run, a loss waiting for its pop
   * and a late record alike: consent went off or the player's data is deleted.
   */
  discard(): void;
};

/**
 * The context module.
 */
export type ContextApi = {
  /**
   * Reads the game state at this moment and trims it: `flow`, `inputs`, `perf`, `screen`, `logs`,
   * `player` and `session`, each from the engine's public API when its plugin is in the app. A
   * reader that throws leaves its part out and names it in `missing`, uncounted. May throw only
   * from the trim, which the caller catches through `guard.read`. `undefined` when `enabled` is off:
   * nothing is read.
   */
  build(flowEvent?: Flow.Events["flow:error"]): ErrorContext | undefined;
};

/**
 * The forget module.
 */
export type ForgetApi = {
  /**
   * `forget()`: stores the request and does the local part, then asks `transport` to send it. A
   * call that cannot store one emits its reason and changes nothing.
   */
  request(): void;
  /**
   * Reads the request an earlier start left, ticks down its pause and, when the app died inside
   * the local part (the stored player id is the id to forget), finishes the local part before
   * anything is collected.
   */
  load(): void;
};

/**
 * @file game plugin — a lost GPU, recorded once by its outcome and never at the loss. The renderer
 * pushes the lifecycle reason `"device-lost"`, then (1) restores in place and pops it, (2) reloads
 * the page, and the next start logs `renderer:gpu-lost-before` with `reloaded: true`, or (3) stays
 * paused until the player closes the game. A push with collection on leaves the note of `gpu.ts`;
 * the pop records `error.gpu-lost`, handled, and removes it. A later start that finds the note
 * records the loss late when its session opens: handled when the reload was seen, at this start or
 * kept in the note by an earlier one, unhandled otherwise. The note stays until that record is
 * written.
 *
 * Since `@moku-labs/game` 0.15.259 a loss has a key, `lossId`. The lifecycle event does not carry
 * it and a hook on `renderer:device-lost` would make the renderer a dependency, so the key is read
 * from the engine's log line `renderer:gpu-lost`, logged in the same synchronous call as the push,
 * and kept in the note. The kernel runs only the first hook of an event inside `emit` and the
 * others a microtask later, so the line reaches the sink before this plugin's `lifecycle:changed`
 * hook, or after it: the key waits in memory (`pending`) for the push, or joins the note the push
 * wrote. A note with a key takes only the `renderer:gpu-lost-before` entry with the
 * same key, and `restoreFailed: true` in it means the page never left: unhandled. A note without a
 * key (an older engine, a note of 0.0.7) takes any entry of a reload.
 *
 * The engine logs its entry (level `warn`) in the renderer's `onStart`. The screen set comes before
 * a game's plugins, so that is before this plugin adds its log sink: the start reads the entries
 * the log already holds (`ctx.log.trace()`), and the sink sees one logged later. The session opens
 * when the save loads in `flow.run()`, which the game calls after every plugin started: by then the
 * entry was seen, so the decision at the open never misses it.
 */
import type { LogEntry } from "@moku-labs/common/browser";
import { clearGpuNote, lossKeyOf, readGpuNote, writeGpuNote } from "../gpu";
import type { ErrorsApi, GpuApi } from "../modules";
import { isObject } from "../store";
import type { Scope } from "../types";

/** The error of `error.gpu-lost`: the engine reports the loss, not a thrown value. */
const deviceLost = { name: "DeviceLost", message: "The GPU device was lost.", stack: "" };

/** The engine's log event of a loss an earlier run kept (`renderer/loss.ts`, `@moku-labs/game`). */
const lostBefore = "renderer:gpu-lost-before";

/** The engine's log event of a loss, logged in the same call as the lifecycle push. */
const lostNow = "renderer:gpu-lost";

/**
 * Whether a log entry is the engine's word that the waiting loss reloaded the page. Only
 * `reloaded`, `lossId` and `restoreFailed` are read. A loss with a key takes only the entry with
 * the same key, and not one whose every restore failed: the engine marked `reloaded` before the
 * page left, and it never left. A loss without a key takes any entry of a reload, as 0.0.7.
 *
 * @param entry - The log entry.
 * @param lossId - The key of the waiting loss, or `undefined` when its note has none.
 * @returns Whether it reports the reload of that loss.
 */
function isReload(entry: LogEntry, lossId: string | undefined): boolean {
  if (entry.event !== lostBefore || !isObject(entry.data)) return false;
  if (entry.data.reloaded !== true) return false;
  if (lossId === undefined) return true;
  return entry.data.lossId === lossId && entry.data.restoreFailed !== true;
}

/**
 * Builds the lost-GPU module, the one writer of `state.errors.gpu`.
 *
 * @param scope - The module scope.
 * @param errors - The errors module, which keys, caps and writes the record.
 * @returns The lost-GPU module.
 */
export function createGpuApi(scope: Scope, errors: Pick<ErrorsApi, "record" | "late">): GpuApi {
  const { state } = scope;
  const gpu = state.errors.gpu;

  const settle: GpuApi["settle"] = () => {
    if (!gpu.before) return;
    gpu.before = false;
    errors.late("error.gpu-lost", deviceLost, gpu.reloaded);
    gpu.reloaded = false;
    gpu.lossId = undefined;

    // The record is written: only now may the note go.
    clearGpuNote(scope);
  };

  /**
   * The engine's line of a loss: its key is held in memory for the push, and goes into the note
   * when the push already wrote it. Nothing is stored while no loss is open.
   *
   * @param entry - The log entry.
   */
  const keep = (entry: LogEntry): void => {
    if (entry.event !== lostNow || !isObject(entry.data)) return;
    gpu.pending = lossKeyOf(entry.data.lossId);
    if (gpu.open && gpu.pending !== undefined) {
      writeGpuNote(scope, { reloaded: false, lossId: gpu.pending });
    }
  };

  const seen: GpuApi["seen"] = entry => {
    keep(entry);
    if (!gpu.before || gpu.reloaded || !isReload(entry, gpu.lossId)) return;
    gpu.reloaded = true;

    // The engine logs it once: a start that records nothing keeps it for the next one.
    writeGpuNote(scope, { reloaded: true, lossId: gpu.lossId });
  };

  const load: GpuApi["load"] = () => {
    // A damaged or foreign note is removed and does nothing more; a note is kept until recorded.
    const note = readGpuNote(scope);
    if (note === undefined) {
      clearGpuNote(scope);
      return;
    }
    gpu.before = true;
    gpu.reloaded = note.reloaded;
    gpu.lossId = note.lossId;

    // The engine started first and logged its entry before the sink existed.
    for (const entry of scope.log?.trace() ?? []) seen(entry);
  };

  const changed: GpuApi["changed"] = event => {
    if (event.reason !== "device-lost") return;

    // The loss: nothing at all while collection is off; else one note, kept until its end, and a
    // second push before the pop writes the same one. The event has no key: the engine's line of
    // the loss has it, and comes before this hook or after it (`keep` serves both orders).
    if (event.action === "push") {
      if (!state.core.on) {
        gpu.pending = undefined;
        return;
      }
      gpu.open = true;
      writeGpuNote(scope, { reloaded: false, lossId: gpu.pending });
      return;
    }

    // The loss ended: its key is of no further use. The restore of a loss of this run: handled.
    gpu.pending = undefined;
    if (!gpu.open) return;
    gpu.open = false;
    clearGpuNote(scope);
    errors.record("error.gpu-lost", deviceLost, true);
  };

  const discard: GpuApi["discard"] = () => {
    clearGpuNote(scope);
    gpu.open = false;
    gpu.before = false;
    gpu.reloaded = false;
    gpu.lossId = undefined;
    gpu.pending = undefined;
  };

  return { changed, load, seen, settle, discard };
}

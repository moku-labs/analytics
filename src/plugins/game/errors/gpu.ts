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
 * The engine logs its entry (level `warn`) in the renderer's `onStart`. The screen set comes before
 * a game's plugins, so that is before this plugin adds its log sink: the start reads the entries
 * the log already holds (`ctx.log.trace()`), and the sink sees one logged later. The session opens
 * when the save loads in `flow.run()`, which the game calls after every plugin started: by then the
 * entry was seen, so the decision at the open never misses it.
 */
import type { LogEntry } from "@moku-labs/common/browser";
import { clearGpuNote, readGpuNote, writeGpuNote } from "../gpu";
import type { ErrorsApi, GpuApi } from "../modules";
import { isObject } from "../store";
import type { Scope } from "../types";

/** The error of `error.gpu-lost`: the engine reports the loss, not a thrown value. */
const deviceLost = { name: "DeviceLost", message: "The GPU device was lost.", stack: "" };

/** The engine's log event of a loss an earlier run kept (`renderer/loss.ts`, `@moku-labs/game`). */
const lostBefore = "renderer:gpu-lost-before";

/**
 * Whether a log entry is the engine's word that a loss reloaded the page. Only `reloaded` is read.
 *
 * @param entry - The log entry.
 * @returns Whether it reports a reload.
 */
function isReload(entry: LogEntry): boolean {
  return entry.event === lostBefore && isObject(entry.data) && entry.data.reloaded === true;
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

    // The record is written: only now may the note go.
    clearGpuNote(scope);
  };

  const seen: GpuApi["seen"] = entry => {
    if (!gpu.before || gpu.reloaded || !isReload(entry)) return;
    gpu.reloaded = true;

    // The engine logs it once: a start that records nothing keeps it for the next one.
    writeGpuNote(scope, { reloaded: true });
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

    // The engine started first and logged its entry before the sink existed.
    for (const entry of scope.log?.trace() ?? []) seen(entry);
  };

  const changed: GpuApi["changed"] = event => {
    if (event.reason !== "device-lost") return;

    // The loss: nothing at all while collection is off; else one note, kept until its end, and a
    // second push before the pop writes the same one.
    if (event.action === "push") {
      if (!state.core.on) return;
      gpu.open = true;
      writeGpuNote(scope, { reloaded: false });
      return;
    }

    // The restore of a loss of this run: handled.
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
  };

  return { changed, load, seen, settle, discard };
}

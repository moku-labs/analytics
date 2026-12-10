/**
 * @file game plugin — a lost GPU, recorded once by its outcome and never at the loss. The renderer
 * pushes the lifecycle reason `"device-lost"`, then (1) restores in place and pops it, (2) reloads
 * the page, and the next start logs `renderer:gpu-lost-before` with `reloaded: true`, or (3) stays
 * paused until the player closes the game. The push leaves the note of `gpu.ts`; the pop records
 * `error.gpu-lost`, handled, and removes it; the next start that finds the note records the loss
 * late: handled when it saw the reload, unhandled otherwise.
 *
 * The engine logs its entry (level `warn`) in the renderer's `onStart`. The screen set comes before
 * a game's plugins, so that is before this plugin adds its log sink: the start reads the entries
 * the log already holds (`ctx.log.trace()`), and the sink sees one logged later. The late record is
 * written when the entry is seen with a session open, else at the first pack of the session, which
 * comes after every plugin started.
 */
import type { LogEntry } from "@moku-labs/common/browser";
import { clearGpuNote, readGpuNote, writeGpuNote } from "../gpu";
import type { ErrorsApi, GpuApi } from "../modules";
import { isObject } from "../store";
import type { Scope } from "../types";

/** The error of `error.gpu-lost`: the engine reports the loss, not a thrown value. */
const deviceLost = { name: "DeviceLost", message: "The GPU device was lost.", stack: "" };

/** The engine's log event of a loss an earlier run kept (`renderer/loss.ts` of `@moku-labs/game`). */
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
 * Builds the lost-GPU module.
 *
 * @param scope - The module scope.
 * @param errors - The errors module, which keys, caps and writes the record.
 * @returns The lost-GPU module.
 */
export function createGpuApi(scope: Scope, errors: Pick<ErrorsApi, "record" | "late">): GpuApi {
  const { state, seams } = scope;
  const gpu = state.errors.gpu;

  const settle: GpuApi["settle"] = () => {
    if (!gpu.before) return;
    gpu.before = false;
    errors.late("error.gpu-lost", deviceLost, gpu.reloaded);
  };

  const seen: GpuApi["seen"] = entry => {
    if (!isReload(entry)) return;
    gpu.reloaded = true;

    // With a session open the record goes now; else at the session's first pack.
    if (state.sessions.session !== undefined) settle();
  };

  const load: GpuApi["load"] = () => {
    // The note is read once and removed: a damaged or foreign one does nothing more.
    const note = readGpuNote(scope);
    clearGpuNote(scope);
    if (note === undefined) return;
    gpu.before = true;

    // The engine started first and logged its entry before the sink existed.
    for (const entry of scope.log?.trace() ?? []) seen(entry);
  };

  const changed: GpuApi["changed"] = event => {
    if (event.reason !== "device-lost") return;

    // The loss: one note, kept until its end; a second push before the pop writes the same one.
    if (event.action === "push") {
      gpu.open = true;
      writeGpuNote(scope, { session: state.sessions.session?.id ?? "", at: seams.now() });
      return;
    }

    // The restore of a loss of this run: handled.
    if (!gpu.open) return;
    gpu.open = false;
    clearGpuNote(scope);
    errors.record("error.gpu-lost", deviceLost, true);
  };

  return { changed, load, seen, settle };
}

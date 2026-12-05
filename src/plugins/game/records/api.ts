/**
 * @file game plugin — `records`: the one door into the session buffer. It drops what the schema,
 * `control` or the buffer limit does not allow, keeps only the fields the schema or the family table
 * lists with the right type (the privacy filter), and stamps `t` from the tick counter.
 */
import type { FieldValue, Severity } from "../../../protocol";
import type { GameContext } from "../types";

/**
 * The records module.
 */
export type RecordsApi = {
  /**
   * Adds one record to the buffer, or drops it and counts it in `dropped`: the collector is off,
   * the name is not in `schema.names`, its family is in `control.off`, `control.only` is set and
   * does not match. A full buffer drops its oldest record that is neither an error nor a session
   * record.
   */
  add(name: string, sev: Severity, by: string, fields: { [field: string]: FieldValue }): void;
  /** Empties the buffer and the stored queue: consent was switched off. */
  clear(): void;
};

/**
 * Builds the records module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createRecordsApi(_ctx: GameContext): RecordsApi {
  throw new Error("not implemented");
}

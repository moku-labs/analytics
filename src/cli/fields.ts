/**
 * @file The list of collected fields as text, for the privacy policy and the store forms (build
 * stage 1). Formats the rows of `fieldsOf`; node-free.
 */
import type { Schema } from "../protocol";
import { fieldsOf } from "../protocol";
import type { CliIo } from "./types";

/**
 * Prints one line per row of `fieldsOf(schema)`: `where.field`, the kind and the note, separated
 * by tabs, so the list pastes into a spreadsheet.
 *
 * @param input - The input of the command.
 * @param input.schema - The schema whose fields are listed.
 * @param io - The seam; only `print` is used.
 * @example
 * const lines: string[] = [];
 * printFields({ schema }, { print: line => lines.push(line) }); // lines[0]: "packet.packet\ttext\t…"
 */
export function printFields(input: { schema: Schema }, io: Pick<CliIo, "print">): void {
  for (const row of fieldsOf(input.schema)) {
    io.print(`${row.where}.${row.field}\t${row.kind}\t${row.note}`);
  }
}

/**
 * @file The list of collected fields as text, for the privacy policy and the store forms (build
 * stage 1). Formats the rows of `fieldsOf`; node-free.
 */
import type { Schema } from "../protocol";
import type { CliIo } from "./types";

/**
 * Prints one line per row of `fieldsOf(schema)`.
 *
 * @param _input - The input of the command.
 * @param _input.schema - The schema whose fields are listed.
 * @param _io - The seam; only `print` is used.
 * @throws {Error} Always, until build stage 1.
 * @example
 * printFields({ schema: defineSchema({ version: "1-0-0" }) }, { print: line => lines.push(line) });
 */
export function printFields(_input: { schema: Schema }, _io: Pick<CliIo, "print">): void {
  throw new Error("not implemented");
}

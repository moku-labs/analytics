#!/usr/bin/env node
/**
 * @file The `moku-analytics` bin: `sourcemaps upload` and `fields` (contract 05; build stage 5
 * parses the arguments and calls the helpers of `./cli`). Output goes through the branded console
 * of `@moku-labs/common/cli` (MC1).
 */
import { type BrandConsole, createBrandConsole } from "@moku-labs/common/cli";

/**
 * Runs one command line of the bin and returns its exit code. Until build stage 5 every command
 * prints "not implemented" and fails.
 *
 * @param _argv - The arguments after the bin name.
 * @param ui - The branded console the bin prints through.
 * @returns The exit code: `1` until build stage 5.
 * @example
 * main(["fields", "--schema", "schema.json"]); // 1, prints "not implemented"
 */
export function main(_argv: readonly string[], ui: BrandConsole = createBrandConsole()): number {
  ui.error("not implemented");
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

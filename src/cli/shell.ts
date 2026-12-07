/**
 * @file Runs one command of the machine for the bin: the real `CliIo.run`. Node only.
 */
import { spawn } from "node:child_process";

/**
 * Runs a command with its arguments (no shell, so no argument is read as one), writes `input` to
 * its standard input, and resolves its exit code and standard output. Its errors go to the bin's
 * own error stream. Never rejects: a command that cannot start answers code 1.
 *
 * @param command - The program.
 * @param args - Its arguments.
 * @param input - Standard input, for a secret; absent: none.
 * @returns The exit code and the standard output.
 * @example
 * const { code, stdout } = await runCommand("bunx", ["wrangler", "d1", "list", "--json"]);
 */
export function runCommand(
  command: string,
  args: readonly string[],
  input?: string
): Promise<{ code: number; stdout: string }> {
  return new Promise(resolve => {
    const child = spawn(command, [...args], { stdio: ["pipe", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", chunk => {
      stdout += String(chunk);
    });
    // The command may close its input first (a refusal), and may not exist at all.
    child.stdin.on("error", () => {});
    child.on("error", () => resolve({ code: 1, stdout }));
    child.on("close", code => resolve({ code: code ?? 1, stdout }));
    child.stdin.end(input ?? "");
  });
}

import { describe, expect, it } from "vitest";
import { runCommand } from "../../shell";

const node = process.execPath;

describe("runCommand", () => {
  // Catches the secret of `wrangler secret put` never reaching the command (standard input not
  // written), and the output lost or cut.
  it("writes standard input to the command and resolves its standard output", async () => {
    const echo = ["-e", "process.stdin.pipe(process.stdout)"];
    expect(await runCommand(node, echo, "secret-value")).toEqual({
      code: 0,
      stdout: "secret-value"
    });
  });

  // Catches an exit code taken as 0 (a failed Wrangler step passing), and a command that does not
  // exist rejecting instead of answering code 1: nothing may throw out of a helper.
  it("resolves the exit code of the command, and code 1 for a command that does not exist", async () => {
    expect(await runCommand(node, ["-e", "process.exit(3)"])).toEqual({ code: 3, stdout: "" });
    expect(await runCommand("moku-analytics-no-such-command", [])).toEqual({ code: 1, stdout: "" });
  });

  // Catches a command killed by a signal (no exit code) read as success: a Wrangler step that was
  // killed would let the registry be rewritten over a database that is still there.
  it("resolves code 1 for a command that a signal ended", async () => {
    const killed = await runCommand(node, ["-e", "process.kill(process.pid, 'SIGKILL')"]);
    expect(killed.code).toBe(1);
  });
});

import { createBrandConsole } from "@moku-labs/common/cli";
import { describe, expect, it } from "vitest";
import { type BinIo, main } from "../../../bin";
import { usage } from "../../commands";

/** A branded console that writes into arrays, and a seam that records every call. */
function setup() {
  const out: string[] = [];
  const errors: string[] = [];
  const calls: string[] = [];
  const ui = createBrandConsole({
    write: line => out.push(line),
    writeError: line => errors.push(line),
    color: false
  });
  const io: BinIo = {
    read: async () => {
      calls.push("read");
      return "{}";
    },
    list: async () => {
      calls.push("list");
      return [];
    },
    put: async () => {
      calls.push("put");
      return { status: 200 };
    },
    env: () => {
      calls.push("env");
      return undefined;
    },
    run: async () => {
      calls.push("run");
      return { code: 0, stdout: "" };
    },
    write: async () => {
      calls.push("write");
    },
    load: async () => {
      calls.push("load");
      return {};
    }
  };
  return { out, errors, calls, ui, io };
}

describe("bin: help", () => {
  // Catches a help request that exits 1 like a typo, prints the usage on standard error (a build
  // log shows it as a failure), or runs a command before it notices the word.
  it.each([
    ["--help"],
    ["-h"],
    ["help"]
  ])("%s prints the usage on stdout, exits 0 and runs nothing", async word => {
    const { out, errors, calls, ui, io } = setup();
    expect(await main([word], ui, io)).toBe(0);
    expect(out.join("\n")).toContain(usage);
    expect(out.join("\n")).toContain("--help");
    expect(errors).toEqual([]);
    expect(calls).toEqual([]);
  });

  // Catches a help flag that is ignored once a command word is in front of it, so the command
  // goes on to run (here `project create`, which would call Wrangler) instead of printing.
  it("--help after a command prints the general usage, exits 0 and runs nothing", async () => {
    const { out, errors, calls, ui, io } = setup();
    expect(await main(["project", "create", "--help"], ui, io)).toBe(0);
    expect(out.join("\n")).toContain(usage);
    expect(errors).toEqual([]);
    expect(calls).toEqual([]);
  });

  // Catches help handling that swallows every unknown word: a typo must still exit 1 on stderr.
  it("an unknown word still exits 1 with the usage on stderr", async () => {
    const { out, errors, calls, ui, io } = setup();
    expect(await main(["helpme"], ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("unknown command");
    expect(out).toEqual([]);
    expect(calls).toEqual([]);
  });

  // Catches `help` matched anywhere in the line: only the first word asks for help.
  it("help as a non-first word is not help: exits 1 with the usage on stderr", async () => {
    const { out, errors, calls, ui, io } = setup();
    expect(await main(["project", "help"], ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("unknown command");
    expect(out).toEqual([]);
    expect(calls).toEqual([]);
  });

  // Catches an empty argument list that starts to print help or run a command instead of refusing.
  it("an empty argument list exits 1 with the usage on stderr and runs nothing", async () => {
    const { out, errors, calls, ui, io } = setup();
    expect(await main([], ui, io)).toBe(1);
    expect(errors.join("\n")).toContain(usage);
    expect(out).toEqual([]);
    expect(calls).toEqual([]);
  });
});

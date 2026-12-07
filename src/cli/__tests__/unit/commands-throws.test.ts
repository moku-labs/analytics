import { createBrandConsole } from "@moku-labs/common/cli";
import { describe, expect, it } from "vitest";
import { type CommandIo, schemaRegister } from "../../commands";

describe("schema register called without the bin", () => {
  // Catches `schemaRegister` rejecting when the module cannot be imported: the `load` call ran
  // outside any try, so only the bin's own catch turned it into an exit code.
  it("prints the reason and returns 1 when the module fails to load", async () => {
    const errors: string[] = [];
    const ui = createBrandConsole({
      write: () => {},
      writeError: line => errors.push(line),
      color: false
    });
    const ran: string[][] = [];
    const io: CommandIo = {
      read: async () => "{}",
      write: async () => {},
      run: async (_command, args) => {
        ran.push([...args]);
        return { code: 0, stdout: "" };
      },
      load: async () => {
        throw new Error("Cannot find module");
      }
    };
    const flags = new Map([
      ["project", "mm7k2"],
      ["schema", "game.schema.mjs"],
      ["shared", "console"]
    ]);
    expect(await schemaRegister(flags, ui, io)).toBe(1);
    expect(errors.join("\n")).toContain("moku-analytics: Cannot find module");
    expect(ran).toEqual([]);
  });
});

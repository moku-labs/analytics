import { describe, expect, it } from "vitest";
import { defineSchema, fieldsOf } from "../../../protocol";
import { printFields } from "../../fields";

describe("fields: one line per row of fieldsOf, player.id among them", () => {
  // Catches a policy list that prints fewer fields than leave the phone (rows joined, rows
  // skipped), or that leaves out the player id.
  it("prints each row as where.field, kind and note, separated by tabs", () => {
    const schema = defineSchema({ version: "1-0-0", offers: ["starter"] });
    const lines: string[] = [];
    printFields({ schema }, { print: line => lines.push(line) });

    const rows = fieldsOf(schema);
    expect(lines).toEqual(rows.map(row => `${row.where}.${row.field}\t${row.kind}\t${row.note}`));
    expect(lines.filter(line => line.startsWith("player.id\t"))).toHaveLength(1);
  });
});

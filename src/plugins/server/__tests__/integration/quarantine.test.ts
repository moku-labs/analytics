import { describe, expect, it } from "vitest";
import { at, bench, packet, playerA, record, rows, rowsOf, send } from "./harness";

const junk = (id: string) => packet(id, playerA, { records: [record("shop.opened")] });

describe("quarantine", () => {
  it("rows stop at limits.quarantineRows and only a pending counter moves", async () => {
    const test = await bench({ limits: { quarantineRows: 3 } });
    at("2026-12-05T10:00:00Z");
    const written = await rowsOf(test, async () => {
      for (let index = 0; index < 5; index += 1) {
        const answer = await send(test, junk(`p-q-${index}`));
        expect(answer.body.status).toBe("quarantined");
      }
    });
    expect(written).toBe(3);
    const stored = await rows(test.game, "SELECT reason, detail, schema, version FROM quarantine");
    expect(stored).toHaveLength(3);
    expect(stored[0]).toEqual({
      reason: "unknown-name",
      detail: "shop.opened",
      schema: "1-0-0",
      version: "1.0.3"
    });
    expect(await rows(test.game, "SELECT * FROM counters")).toEqual([]);
    await send(test, packet("p-ok-1", playerA));
    expect(await rows(test.game, "SELECT name, value FROM counters")).toEqual([
      { name: "packets.quarantined", value: 2 }
    ]);
  });

  it("keeps the body cut to 4 000 characters", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const long = packet("p-long", playerA, {
      records: Array.from({ length: 60 }, () => record("shop.opened", {}, 123_456))
    });
    await send(test, long);
    const [stored] = await rows<{ body: string; size: number }>(
      test.game,
      "SELECT body, size FROM quarantine"
    );
    expect(stored?.body.length).toBe(4000);
    expect(stored?.size).toBe(JSON.stringify(long).length);
  });
});

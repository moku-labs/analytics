import { describe, expect, it } from "vitest";
import { at, bench, packet, playerA, record, rows, rowsOf, send } from "./harness";

describe("flood", () => {
  it("1 000 repeats and 1 000 junk packets with a valid signature write at most limits.quarantineRows rows", {
    timeout: 120_000
  }, async () => {
    const quarantineRows = 10;
    const test = await bench({ limits: { quarantineRows } });
    at("2026-12-05T10:00:00Z");
    const stored = packet("p-stored", playerA);
    const first = await send(test, stored);
    expect(first.body.status).toBe("accepted");
    const statuses = new Map<string, number>();
    const count = (key: string) => statuses.set(key, (statuses.get(key) ?? 0) + 1);
    const written = await rowsOf(test, async () => {
      for (let index = 0; index < 1000; index += 1) {
        const repeat = await send(test, stored);
        count(String(repeat.body.status));
        const junk =
          index % 2 === 0
            ? `{"packet":"j-${index}","junk":true}`
            : packet(`j-${index}`, playerA, { records: [record("shop.opened")] });
        const answer = await send(test, junk);
        count(String(answer.body.status ?? answer.status));
      }
    });
    expect(written).toBeLessThanOrEqual(quarantineRows);
    expect(Object.fromEntries(statuses)).toEqual({
      duplicate: 1000,
      400: 500,
      quarantined: 500
    });
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM packets")).toEqual([{ n: 1 }]);
  });
});

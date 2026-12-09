import { describe, expect, it } from "vitest";
import { dropBelow, readStored } from "../../store";
import { at, bench, packet, playerA, rows, send } from "./harness";

describe("store", () => {
  it("read returns the stored packet and drop removes a range", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const sent = [1, 2, 3, 4].map(index => packet(`p-${index}`, playerA));
    for (const each of sent) await send(test, each);

    // The stored packet comes with the server time it was received (delta T4).
    const { player, ...body } = sent[0] ?? packet("p-1");
    const withoutPlayer = { ...body, receivedAt: Date.parse("2026-12-05T10:00:00Z") };
    expect(await readStored(test.game, 1)).toEqual(withoutPlayer);
    expect(await readStored(test.game, 1, "Zz9y8x7w6v5u4t3s2r1q0A")).toEqual(withoutPlayer);
    expect(await readStored(test.game, 1, playerA)).toEqual({ ...withoutPlayer, player });
    expect(await readStored(test.game, 99)).toBeUndefined();

    const cut = dropBelow(test.game, 3);
    const [, dropped] = await test.game.batch([cut.empty, cut.drop]);
    expect(dropped?.meta.changes).toBe(2);
    expect(await rows(test.game, "SELECT id FROM packets ORDER BY id")).toEqual([
      { id: 3 },
      { id: 4 }
    ]);
    expect(await readStored(test.game, 2)).toBeUndefined();
  });
});

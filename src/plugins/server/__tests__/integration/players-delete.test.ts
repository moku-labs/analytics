// `players.delete` (spec 04, delta spec A3 and the plan check): what the walk of one id removes, and
// when. Every test fills a fresh local D1 with the read fixture and runs the real rollups.
import { describe, expect, it } from "vitest";
import { deletePlayer } from "../../players/api";
import { rows } from "./harness";
import { P2, readBench } from "./read-bench";

const columns =
  "packet, day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, body";

describe("players.delete", { timeout: 30_000 }, () => {
  // Catches the bounded range of the open day: a packet of the id that commits after the call's
  // reads (here: between the read and the batch) would stay in `packets` with no row pointing at it.
  it("players.delete: a packet of the id that commits between the last call's reads and its batch is removed with the day's player_days row", async () => {
    const test = await readBench();
    let calls = 0;
    // The first batch of `deletePlayer` is its read; a packet of P2 lands before the second.
    const racing = {
      prepare: (sql: string) => test.game.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        calls += 1;
        if (calls === 2) {
          await test.game
            .prepare(
              `INSERT INTO packets (${columns}) SELECT 'p-race', day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, body FROM packets WHERE id = 13`
            )
            .run();
        }
        return test.game.batch(statements);
      }
    } as unknown as D1Database;
    const answer = await deletePlayer(racing, P2, "2026-12-05");
    // Packets 2, 4 and 13 were read; 14 landed after the read and is the newest row of the table.
    expect(answer).toEqual({
      deleted: { packets: 4, quarantine: 0, days: 3, player: 1 },
      more: false
    });
    const left = await rows<{ id: number; player: string; body: string }>(
      test.game,
      "SELECT id, player, body FROM packets WHERE id >= 12 ORDER BY id"
    );
    expect(left).toEqual([expect.objectContaining({ id: 12 }), { id: 14, player: "", body: "" }]);
    expect(await rows(test.game, "SELECT day FROM player_days WHERE player = ?", P2)).toEqual([]);
    expect(await rows(test.game, "SELECT player FROM players WHERE player = ?", P2)).toEqual([]);
  });
});

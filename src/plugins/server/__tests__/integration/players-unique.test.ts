/* oxlint-disable unicorn/no-null -- `players: null` is the wire value of a group under 5 */
// `players.unique` by group and by flag, on the read fixture: 8 players over 2026-12-03 to 12-05,
// 5 on Android (3 in UA, 2 in PL) and 3 on iOS (UA); 6 of them paid and 2 had a crash.
import { describe, expect, it } from "vitest";
import { project } from "./harness";
import { readBench, readHttp } from "./read-bench";

const route = `/v1/read/projects/${project}/players/unique`;
const range = { from: "2026-12-03", to: "2026-12-05" };
const few = { players: null, playersWhy: "few" };

describe("players.unique", { timeout: 30_000 }, () => {
  // Catches a group of fewer than 5 players shown as a number (the under-5 rule), a platform or
  // country row that names the wrong group or is out of order, flags that are ignored (everyone
  // counted as a payer), and a range with no player that answers no row or a crash.
  it("groups by platform and by country, hides a group under 5, filters by flag, and answers one row for an empty range", async () => {
    const test = await readBench();
    const call = async (body: object) => {
      const answer = await readHttp(test, "admin", route, { ...range, ...body });
      expect(answer.status).toBe(200);
      return answer.body as { estimated: boolean; rows: object[] };
    };
    expect(await call({ by: "platform" })).toEqual({
      estimated: false,
      rows: [
        { platform: "android", players: 5, playersWhy: null },
        { platform: "ios", ...few }
      ]
    });
    expect(await call({ by: "country" })).toEqual({
      estimated: false,
      rows: [
        { country: "PL", ...few },
        { country: "UA", players: 6, playersWhy: null }
      ]
    });
    expect(await call({ filters: { paid: true } })).toEqual({
      estimated: false,
      rows: [{ players: 6, playersWhy: null }]
    });
    expect(await call({ filters: { crashed: true } })).toEqual({ estimated: false, rows: [few] });
    expect(await call({ from: "2026-11-01", to: "2026-11-02" })).toEqual({
      estimated: false,
      rows: [few]
    });

    // A sampled player stands for 2: the count is 6 on Android and the answer says estimated.
    await test.game.prepare("UPDATE player_days SET sample = 2 WHERE player LIKE 'Ab%'").run();
    expect(await call({ by: "platform" })).toMatchObject({
      estimated: true,
      rows: [{ platform: "android", players: 6 }, { platform: "ios" }]
    });
  });
});

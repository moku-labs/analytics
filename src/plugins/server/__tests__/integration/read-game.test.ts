// `metrics.query` of a free event `game.<name>` (delta spec D, contract 10 section 2): one row per day
// and pair of keys, with `count` and one sum per number field of the event.
import { describe, expect, it } from "vitest";
import { defineSchema, schemaData } from "../../../../protocol";
import { at, bench, packet, playerA, playerB, playerC, project, send } from "./harness";
import { hidden, readHttp } from "./read-bench";

const events = defineSchema({
  version: "1-1-0",
  game: "memory-missing",
  events: {
    "album.packOpened": {
      rarity: ["common", "rare"],
      fresh: "boolean",
      cards: "number",
      dust: "number"
    }
  }
});

/** One `game.album.packOpened` record. */
const opened = (rarity: string, fresh: boolean, cards: number, dust: number) => ({
  name: "game.album.packOpened",
  t: 10,
  sev: "info" as const,
  by: "app",
  a: { rarity, fresh, cards, dust }
});

describe("read of a game event", { timeout: 30_000 }, () => {
  // Catches a row that keeps the old `sum` (0), one that drops a number field, a sum that is not
  // summed per pair of keys, and a small row that shows its sums.
  it("read: a game event row carries k1, k2, count and one sum per number field", async () => {
    const test = await bench();
    const admin = { id: "admin@example.com", role: "admin" as const };
    await test.app.analytics.read.projects.registerSchema(test.env, admin, {
      project,
      data: schemaData(events)
    });
    at("2026-12-05T10:00:00Z");
    const players = [playerA, playerB, playerC];
    for (let index = 1; index <= 6; index += 1) {
      await send(test, {
        ...packet(`p-${index}`, players[index % 3] ?? playerA),
        schema: "1-1-0",
        records: [opened("rare", true, index, 10)]
      });
    }
    for (let index = 7; index <= 8; index += 1) {
      await send(test, {
        ...packet(`p-${index}`, playerA),
        schema: "1-1-0",
        records: [opened("common", false, 1, 1)]
      });
    }
    await test.app.analytics.rollup.hourly(test.env);
    const day = { from: "2026-12-05", to: "2026-12-05" };
    const ask = (metric: string) =>
      readHttp(test, "read", `/v1/read/projects/${project}/metrics`, {
        metric,
        range: day,
        by: ["k1", "k2"]
      });
    const answer = await ask("game.album.packOpened");
    expect(answer.status).toBe(200);
    const rows = (answer.body as { rows: Record<string, unknown>[] }).rows;
    const rare = rows.find(row => row.k1 === "rare");
    const common = rows.find(row => row.k1 === "common");
    expect(rare).toMatchObject({
      day: "2026-12-05",
      k1: "rare",
      k2: "true",
      count: 6,
      sums: { cards: 21, dust: 60 }
    });
    expect(rare).not.toHaveProperty("sum");
    // Two packets are fewer than 5: the count and every sum are hidden.
    expect(common).toMatchObject({
      k2: "false",
      count: hidden,
      sums: { cards: hidden.value, dust: hidden.value }
    });
    // A field's own cell is still a metric of its own.
    const cards = await ask("game.album.packOpened#cards");
    const own = (cards.body as { rows: Record<string, unknown>[] }).rows;
    expect(own.find(row => row.k1 === "rare")).toMatchObject({
      k1: "rare",
      count: 6,
      sum: 21
    });
  });
});

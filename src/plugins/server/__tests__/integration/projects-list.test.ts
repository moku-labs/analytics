// The "All games" cards are one `batch()` a game, at most `subrequests - 2` of them: the bound is
// the config value, not the default of 50.
import { describe, expect, it } from "vitest";
import { bench } from "./harness";

const admin = { id: "admin@example.com", role: "admin" as const };

describe("projects.list", { timeout: 60_000 }, () => {
  // Catches a card bound that is the constant 50 instead of `config.subrequests`: with 4 calls
  // two games get a card and the others `null`.
  it("projects.list: the games with a card are subrequests - 2 of the config", async () => {
    const test = await bench({ extraProjects: ["g1", "g2", "g3"], subrequests: 4 });
    const listed = await test.app.analytics.read.projects.list(test.env, admin, {});
    const cards = listed.ok ? listed.value.map(entry => entry.card !== null) : [];
    expect(cards.filter(Boolean)).toHaveLength(2);
    expect(cards).toHaveLength(4);
  });
});

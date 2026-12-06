import { describe, expect, it } from "vitest";
import { fakeSeams, idOf, setup, started } from "../fixtures/scope";

const storedId = "Qm3x0c1bq7yJfT2aV9dKzA";

describe("identity", () => {
  // Bug: a player who switched analytics off gets an id anyway; an id lives past 13 months.
  it("identity: no id while consent is off; an id 13 months old is replaced, 12 months old is kept", () => {
    const off = setup();
    off.state.core.started = true;
    off.state.core.consent = false;
    off.kit.sessions.begin();
    expect(off.fake.stored.has("player")).toBe(false);
    expect(off.state.identity.player).toBeUndefined();

    const old = fakeSeams();
    old.stored.set("player", JSON.stringify({ id: storedId, month: "2025-11" }));
    const replaced = started(old);
    expect(replaced.state.identity.player).not.toBe(storedId);
    expect(JSON.parse(old.stored.get("player") ?? "")).toEqual({
      id: replaced.state.identity.player,
      month: "2026-12"
    });

    const young = fakeSeams();
    young.stored.set("player", JSON.stringify({ id: storedId, month: "2025-12" }));
    expect(started(young).state.identity.player).toBe(storedId);
  });

  // Bug: a garbage value or a full storage loses the session's id or throws into the game.
  it("a bad stored value is replaced and a full storage keeps the id for the session only", () => {
    const bad = fakeSeams();
    bad.stored.set("player", "{not json");
    expect(started(bad).state.identity.player).toBe(idOf(1));

    const full = fakeSeams();
    full.seams.storage.set = () => {
      throw new Error("QuotaExceededError");
    };
    const parts = started(full);
    expect(parts.state.identity.player).toBe(idOf(1));
    expect(parts.state.guard.failures).toBe(0);
  });

  // Bug: a random seam that answers junk sends a packet the server refuses for every session.
  it("a random id off the pattern is one failure and the collector stays off", () => {
    const fake = fakeSeams();
    fake.ids.push("short");
    const { state } = started(fake);

    expect(state.guard.failures).toBe(1);
    expect(state.core.on).toBe(false);
    expect(fake.stored.has("player")).toBe(false);
  });
});

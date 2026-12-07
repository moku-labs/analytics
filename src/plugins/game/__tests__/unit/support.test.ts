import { describe, expect, it } from "vitest";
import { defineSchema } from "../../../../protocol";
import { fakeSeams, started } from "../fixtures/scope";

describe("support", () => {
  // Bug: a player cannot ask for their data because the mail does not name their id.
  it("support: the mailto body holds the player id", () => {
    const { kit, state } = started();
    kit.errors.record("error.flow", new RangeError("bad cell"), true);

    const link = kit.support.mailto();

    expect(link.startsWith("mailto:help@kitto.studio?subject=Memory%20Missing&body=")).toBe(true);
    const body = decodeURIComponent(link.split("&body=")[1] ?? "");
    expect(body).toContain(String(state.identity.player));
    expect(body).toContain(String(state.sessions.session?.id));
    expect(body).toContain("1.0.3 (31)");
    expect(body).toContain("RangeError");
    expect(state.records.buffer.at(-1)?.name).toBe("support.opened");
  });

  // Bug: a schema without a support address gives a broken link.
  it("without schema.support the link is empty and nothing is recorded", () => {
    const { kit, state } = started(fakeSeams(), { schema: defineSchema({ version: "1-0-0" }) });
    const before = state.records.buffer.length;

    expect(kit.support.mailto()).toBe("");
    expect(state.records.buffer).toHaveLength(before);
  });
});

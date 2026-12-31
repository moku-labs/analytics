import { createHeadless } from "@moku-labs/game/testing";
import { describe, expect, it } from "vitest";
import { testGame } from "../fixtures/game";
import { drain, type Fake, fakeSeams, schema, sentPackets } from "../fixtures/scope";

/**
 * The session note the collector keeps in the storage.
 *
 * @param fake - The seams.
 * @returns The note.
 */
const noteOf = (fake: Fake) =>
  JSON.parse(fake.stored.get("trail") ?? "{}") as { id: string; background: boolean };

/**
 * The fields of every record of one name in the packets that were sent.
 *
 * @param fake - The seams.
 * @param name - The name of the record.
 * @returns The fields, in order.
 */
const sent = (fake: Fake, name: string) =>
  sentPackets(fake)
    .flatMap(packet => packet.records as { name: string; a: object }[])
    .filter(record => record.name === name)
    .map(record => record.a);

describe("a game started in the background, on the engine's own pause stack", () => {
  // Bug: the engine still holds "background" when the resume starts the new session, so the player
  // on screen is taken for an app in the background and a kill there is hidden as `exited`.
  it("begins in the background; after pop the reasons no longer hold it when the resume begins the next session", async () => {
    const fake = fakeSeams();
    const { app } = testGame({
      project: "mm",
      endpoint: "https://analytics.test",
      key: "k3y",
      schema,
      transport: { dev: "send" },
      seams: fake.seams
    }).headless();
    app.lifecycle.push("background");
    const run = await createHeadless(app);
    const first = noteOf(fake);
    expect(first.background).toBe(true);

    fake.clock.ticks += 31_000;
    app.lifecycle.pop("background");
    await drain();

    const second = noteOf(fake);
    expect(second.id).not.toBe(first.id);
    expect(second.background).toBe(false);

    // The first screen of the new session, then the end of the game: everything is sent.
    await run.walk([{ at: "home", intent: "learn" }]);
    await run.stop();
    await drain();
    expect(sent(fake, "session.end")).toMatchObject([
      { status: "exited", seconds: 0 },
      { status: "ok" }
    ]);
    expect(sent(fake, "session.start").at(-1)).toEqual({ clock: "device" });
    expect(sent(fake, "session.background")).toEqual([]);
  });
});

// Change 2026-12-13-loss-reasons, the seam between the two plugins: a real game plugin counts its
// losses by reason and queues a packet; the server plugin takes that packet through the real ingest
// path of a local D1 (the game's `seams.fetch` is the server's `ingest.accept`), the hourly rollup
// runs, and `quality.summary` answers. The plugin-level tests pin each half alone; this file pins
// what only both together can break.
import { describe, expect, it, vi } from "vitest";
import { drain, fakeSeams, started } from "../../src/plugins/game/__tests__/fixtures/scope";
import {
  at,
  bench,
  nightsDone,
  playerA,
  project,
  projectKey,
  schema
} from "../../src/plugins/server/__tests__/integration/harness";
import { reader } from "../../src/plugins/server/__tests__/integration/read-bench";
import type { Packet } from "../../src/protocol";
import { checkPacket, defaultSwitches, isPacket, limits } from "../../src/protocol";

/** The day the test packets are sent and read. */
const day = "2026-12-05";

/** Errors the player meets beyond the ten the phone keeps, and names the schema does not know. */
const extraErrors = 1;
const unknownNames = 2;

/**
 * A game whose schema is the server's, in a started session with consent on and the network
 * closed, that loses records under three reasons: more records than its buffer holds, two `track`
 * calls with a name the schema does not know, and one distinct error past the ten it keeps.
 *
 * @param fetch - What the game's network does with a request; the default answers nothing.
 * @returns The fake seams, the game's state and kit, and the body the game queued.
 */
function lossyGame(fetch?: NonNullable<ReturnType<typeof fakeSeams>["seams"]["fetch"]>) {
  const fake = fakeSeams();
  fake.clock.now = Date.UTC(2026, 11, 5, 10);
  fake.ids.push(playerA);
  if (fetch) fake.seams.fetch = fetch;
  const parts = started(fake, { schema, project, key: projectKey });
  const { kit } = parts;

  for (let index = 0; index < limits.errors + extraErrors; index += 1) {
    kit.errors.record("error.exception", new Error(`distinct failure ${index}`), true);
  }
  for (let index = 0; index < unknownNames; index += 1) {
    kit.records.track({ name: "nope.never", fields: {} });
  }
  for (let index = 0; index < limits.records + 5; index += 1) {
    kit.records.add("progress.start", "info", "game", { track: "main", step: "intro", attempt: 1 });
  }
  const counted = { ...parts.state.core.lost };

  kit.transport.pack();
  const queued = parts.state.transport.queue[0]?.body ?? "";
  // The network opens after the packing: an error with the network open would pack at once.
  parts.state.transport.network.open = true;
  return { ...parts, fake, counted, queued };
}

/** What `quality.summary` returns that these tests read. */
type Summary = {
  dropped: { packets: number; records: number };
  droppedBy: { reason: string; count: number; packets: number }[];
};

describe("loss reasons, from the phone to the console", { timeout: 30_000 }, () => {
  // Bug: two halves that agree with themselves and not with each other: a name the phone writes
  // and the server folds into `other`, a count the packet carries and the rollup reads as another,
  // a split in the stored body that the summary does not return in the contract's order, or a
  // reason cell that leaks into the total.
  it("losses counted on the phone are the losses the console reads", async () => {
    const test = await bench();
    await nightsDone(test.game, "2026-12-04");
    at("2026-12-05T10:00:00Z");

    const answers: { status: number; verdict: unknown }[] = [];
    const game = lossyGame(async (url, init) => {
      const response = await test.app.analytics.ingest.accept(
        test.env,
        test.exec,
        new Request(url, {
          method: init.method,
          headers: { "content-type": "text/plain;charset=UTF-8" },
          ...(init.body === undefined ? {} : { body: init.body })
        })
      );
      const text = await response.text();
      answers.push({ status: response.status, verdict: JSON.parse(text).status });
      return { status: response.status, text: () => Promise.resolve(text) };
    });

    // What the phone counted, in the contract's order, and what it put on the wire.
    const sent = JSON.parse(game.queued) as Packet;
    expect(game.counted).toEqual({
      "records.buffer": expect.any(Number),
      "records.unknown": unknownNames,
      "errors.limit": extraErrors
    });
    expect(Object.keys(sent.droppedBy ?? {})).toEqual([
      "records.buffer",
      "records.unknown",
      "errors.limit"
    ]);
    expect(sent.droppedBy).toEqual(game.counted);
    const buffered = game.counted["records.buffer"] ?? 0;
    expect(buffered).toBeGreaterThan(0);
    const total = buffered + unknownNames + extraErrors;
    expect(sent.dropped).toBe(total);

    game.kit.transport.send();
    await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 10_000 });
    await drain();
    expect(answers).toEqual([{ status: 200, verdict: "accepted" }]);

    at("2026-12-05T10:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T12:00:00Z");
    const answer = await test.app.analytics.read.quality.summary(test.env, reader, {
      project,
      range: { from: day, to: day }
    });
    if (!answer.ok) throw new Error(`refused ${answer.status} ${answer.error}`);
    const summary = answer.value as unknown as Summary;

    // The console reads the phone's reasons and counts: no `other`, no reason lost on the way, and
    // the totals as they were before the split existed.
    expect(summary.droppedBy).toEqual([
      { reason: "records.buffer", count: buffered, packets: 1 },
      { reason: "records.unknown", count: unknownNames, packets: 1 },
      { reason: "errors.limit", count: extraErrors, packets: 1 }
    ]);
    expect(summary.dropped).toEqual({ packets: 1, records: total });
    expect(summary.droppedBy.reduce((sum, row) => sum + row.count, 0)).toBe(
      summary.dropped.records
    );
  });

  // Bug: a game release that an old server answers with 400, because the split changed what
  // `dropped` is (missing, a fraction, or no longer the total), or a loss the old server cannot
  // read from the packet once it ignores the new field. The old server is not run here: it reads
  // named fields only (`isPacket`, `cleanPacket` of 4f330bf), so the body without the key is the
  // packet it sees.
  it("a packet the game queued still carries dropped as the total, and is whole for a reader that ignores droppedBy", () => {
    const { queued, state } = lossyGame();
    const sent = JSON.parse(queued) as Packet;
    const split = sent.droppedBy ?? {};
    const sum = Object.values(split).reduce((total, count) => total + count, 0);

    expect(Number.isInteger(sent.dropped)).toBe(true);
    expect(sent.dropped).toBe(sum);
    expect(sum).toBeGreaterThan(0);
    // The game's own total moved with it: the split is the same losses, counted once.
    expect(state.core.dropped).toBe(sum);

    const { droppedBy: _ignored, ...old } = sent;
    expect(isPacket(old)).toBe(true);
    const result = checkPacket(old, schema, defaultSwitches);
    expect(result.verdict).toBe("ok");
    if (result.verdict !== "ok") return;
    expect(result.facts.filter(fact => String(fact[0]).startsWith("dropped."))).toEqual([
      ["dropped.packets", "", "", 1, 0],
      ["dropped.records", "", "", sum, 0]
    ]);
    expect(Object.keys(result.packet)).not.toContain("droppedBy");
  });
});

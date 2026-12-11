import { describe, expect, it } from "vitest";
import { trackEffect, trackOf } from "../../effect";
import { createLogSink } from "../../records/sink";
import { fakeSeams, openControl, schema, started } from "../fixtures/scope";

const track = trackOf(schema);

describe("records", () => {
  // Bug: a name or a field the schema does not list, or text a person typed, leaves the phone.
  it("records: an unknown name or field is dropped and counted", () => {
    const { kit, state } = started();
    const before = state.records.buffer.length;

    kit.records.add("game.album.unknown", "info", "game", { fresh: true });
    expect(state.records.buffer).toHaveLength(before);
    expect(state.core.dropped).toBe(1);

    kit.records.add("game.album.packOpened", "info", "game", {
      rarity: "legendary",
      fresh: true,
      note: "typed by a person"
    });
    expect(state.records.buffer.at(-1)?.a).toEqual({ fresh: true });
    expect(state.core.dropped).toBe(3);

    kit.records.track({ name: "session.end", fields: { status: "ok" } });
    expect(state.records.buffer).toHaveLength(before + 1);
    expect(state.core.dropped).toBe(4);
  });

  // Bug: the privacy filter drops the offer a purchase was started from.
  it("records: purchase.done keeps offer", () => {
    const { kit, state } = started();

    kit.records.track(track.record.purchase("crystals.small", "done", undefined, "starter"));

    expect(state.records.buffer.at(-1)).toMatchObject({
      name: "purchase.done",
      sev: "info",
      by: "game",
      a: { product: "crystals.small", offer: "starter" }
    });
  });

  // Bug: the creator loses the last parameter, so purchases are never tied to an offer.
  it("track.purchase passes offer", () => {
    const input = track.record.purchase("crystals.small", "failed", "cancelled-by-store", "weekly");

    expect(input).toEqual({
      name: "purchase.failed",
      fields: { product: "crystals.small", reason: "cancelled-by-store", offer: "weekly" }
    });
    expect(track.purchase("crystals.small", "done")).toMatchObject({
      kind: trackEffect.kind,
      payload: { name: "purchase.done", fields: { product: "crystals.small" } }
    });
  });

  // Bug: the creators write names or fields the family table does not know.
  it("the creators build the records of their families", () => {
    expect(track.record("album.packOpened", { rarity: "rare", fresh: true })).toEqual({
      name: "game.album.packOpened",
      fields: { rarity: "rare", fresh: true }
    });
    expect(track.record.progress("tutorial", "talk", "complete")).toEqual({
      name: "progress.complete",
      fields: { track: "tutorial", step: "talk" }
    });
    expect(track.record.offer("starter", "shown")).toEqual({
      name: "offer.shown",
      fields: { offer: "starter", where: "other" }
    });
    expect(track.record.blocked("crystals", "shop.deal")).toEqual({
      name: "economy.blocked",
      fields: { currency: "crystals", sum: 0, where: "shop.deal" }
    });
  });

  // Bug: a full buffer throws away an error or a session record instead of an ordinary one.
  it("a full buffer drops the oldest ordinary record and keeps errors and session records", () => {
    const { kit, state } = started(fakeSeams(), { transport: { dev: "send", records: 3 } });
    kit.records.add("error.flow", "error", "flow", { type: "Error", message: "x" });
    kit.records.track(track.record.offer("starter", "shown"));
    kit.records.track(track.record.offer("weekly", "shown"));
    kit.records.track(track.record.offer("starter", "closed"));

    expect(state.records.buffer.map(record => record.name)).toEqual([
      "error.flow",
      "offer.shown",
      "offer.closed"
    ]);
    expect(state.records.buffer[1]?.a.offer).toBe("weekly");
    expect(state.core.dropped).toBe(1);
  });

  // Bug: the console switched a family off and the phone keeps sending it.
  it("control.off and control.only drop what the server switched off", () => {
    const { kit, state } = started();
    state.transport.control = { ...openControl(), off: ["offer"] };
    kit.records.track(track.record.offer("starter", "shown"));
    state.transport.control = { ...openControl(), only: ["error", "session.end"] };
    kit.records.track(track.record.progress("tutorial", "talk", "start"));
    kit.records.add("error.flow", "error", "flow", { type: "Error" });

    expect(state.records.buffer.map(record => record.name)).toEqual(["error.flow"]);
    expect(state.core.dropped).toBe(2);
  });

  // Bug: a log entry carries fields the schema does not allow, or the plugin logs itself. An
  // error entry is `log.unknown` only when it carries no exception (`log-errors.test.ts`).
  it("the log sink keeps the allowed fields, names unknown entries without an exception log.unknown and skips its own", () => {
    const { scope, kit, state } = started();
    const sink = createLogSink(scope, kit);

    sink.write({ level: "warn", event: "save.failed", data: { code: 3, path: "/x" }, ts: 0 });
    sink.write({ level: "error", event: "render:boom", data: { secret: "x" }, ts: 0 });
    sink.write({ level: "info", event: "save.failed", data: { code: 1 }, ts: 0 });
    sink.write({ level: "warn", event: "analytics:failed", data: {}, ts: 0 });

    expect(state.records.buffer.map(({ name, sev, a }) => ({ name, sev, a }))).toEqual([
      { name: "log.save.failed", sev: "warn", a: { code: 3 } },
      { name: "log.unknown", sev: "error", a: { event: "render:boom" } }
    ]);
  });
});

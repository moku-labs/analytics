import { afterEach, describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { createDeviceLostHandler, createFlowErrorHandler } from "../../errors/handlers";
import { started } from "../fixtures/scope";

/** A page with `window` events, stubbed on `globalThis`. */
const stubPage = () => {
  const page = new EventTarget();
  vi.stubGlobal("window", page);
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  return page;
};

/**
 * An event with extra fields, as the page fires them.
 *
 * @param type - The event type.
 * @param fields - `error` or `reason`.
 * @returns The event.
 */
const pageEvent = (type: string, fields: Record<string, unknown>) =>
  Object.assign(new Event(type, { cancelable: true }), fields);

const errorNames = (buffer: readonly PacketRecord[]) =>
  buffer.filter(record => record.name.startsWith("error.")).map(record => record.name);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("errors", () => {
  // Bug: one of the four sources is missed, an error still carries the old trail of records, or an
  // 11th error costs a record.
  it("errors: an exception, a rejection, a flow error and a lost GPU each give their record without a trail; the eleventh distinct error is dropped", () => {
    const page = stubPage();
    const { scope, kit, state } = started();
    for (let index = 0; index < 60; index += 1) {
      kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
    }
    const off = kit.errors.listen();

    const thrown = pageEvent("error", { error: new TypeError("x is undefined") });
    page.dispatchEvent(thrown);
    page.dispatchEvent(pageEvent("unhandledrejection", { reason: new Error("load failed") }));
    createFlowErrorHandler(
      scope,
      kit
    )({
      path: "board/merge",
      error: new RangeError("bad cell"),
      rolledBackTo: "board",
      retry: true
    });
    // A lost GPU is recorded at its restore (the pop), not at the loss.
    const deviceLost = createDeviceLostHandler(scope, kit);
    deviceLost({
      reason: "device-lost",
      action: "push",
      reasons: ["device-lost"],
      paused: true,
      resumed: false
    });
    deviceLost({
      reason: "device-lost",
      action: "pop",
      reasons: [],
      paused: false,
      resumed: true
    });

    expect(thrown.defaultPrevented).toBe(false);
    expect(errorNames(state.records.buffer)).toEqual([
      "error.exception",
      "error.rejection",
      "error.flow",
      "error.gpu-lost"
    ]);
    for (const record of state.records.buffer.filter(entry => entry.name.startsWith("error."))) {
      expect(record.a).not.toHaveProperty("trail");
    }

    const more = Array.from({ length: 6 }, (_, index) => new Error(`distinct ${index}`));
    for (const error of more) kit.errors.record("error.flow", error, true);
    const before = state.core.dropped;
    kit.errors.record("error.flow", more[0], true);
    expect(state.core.dropped).toBe(before);
    kit.errors.record("error.flow", new Error("the eleventh"), true);

    expect(errorNames(state.records.buffer)).toHaveLength(10);
    expect(state.core.dropped).toBe(before + 1);
    expect([...state.errors.errors.values()]).toContain(2);
    off();
  });

  // Bug: the plugin's own failure is sent as the game's error.
  it("a failure of the plugin itself is not reported as a game error", () => {
    const page = stubPage();
    const { kit, state } = started();
    kit.errors.listen();
    const own = new Error("plugin bug");
    kit.guard.fail("records", own);

    page.dispatchEvent(pageEvent("error", { error: own }));

    expect(errorNames(state.records.buffer)).toEqual([]);
  });
});

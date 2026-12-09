import type { LogEntry } from "@moku-labs/common/browser";
import { describe, expect, it } from "vitest";
import { createLogSink } from "../../records/sink";
import type { State } from "../../types";
import { started } from "../fixtures/scope";

/** What a person typed into the game, which a log entry's data may hold. */
const typed = "typed by a person";

/**
 * A warning of the log with an event the schema does not know.
 *
 * @param event - The entry's event.
 * @returns The entry, its data holding what a person typed.
 */
const warn = (event: string): LogEntry => ({ level: "warn", event, data: { note: typed }, ts: 0 });

/**
 * The fields of every `log.unknown` record in the buffer.
 *
 * @param state - The plugin state.
 * @returns The fields, in order.
 */
const unknownOf = (state: State) =>
  state.records.buffer.filter(({ name }) => name === "log.unknown").map(({ a }) => a);

/**
 * A started collector with its log sink.
 *
 * @returns The parts and the sink.
 */
const withSink = () => {
  const parts = started();
  return { ...parts, sink: createLogSink(parts.scope, parts.kit) };
};

describe("records: log.unknown", () => {
  // Bug: 736 identical unknown entries cannot be told apart, or the event of an engine entry (with
  // spaces and colons) is lost; or free text or the entry's data reaches the record.
  it("carries the entry's event when it is a log event name, never the entry's data", () => {
    const { sink, state } = withSink();
    sink.write(warn("assets: texture is not loaded yet"));
    sink.write(warn("e".repeat(64)));
    sink.write(warn("e".repeat(65)));
    sink.write(warn("render {boom}"));

    expect(unknownOf(state)).toEqual([
      { event: "assets: texture is not loaded yet" },
      { event: "e".repeat(64) },
      {},
      {}
    ]);
    expect(JSON.stringify(state.records.buffer)).not.toContain(typed);
  });

  // Bug: one noisy event fills the 300-record buffer and pushes the economy and progress records
  // out; or the entries past the cap are counted as lost; or the cap outlives its session.
  it("takes 5 records of one event a session, uncounted past them, and counts again in a new session", () => {
    const { sink, state, kit } = withSink();
    const noisy = "renderer: no texture for asset key";
    for (let index = 0; index < 5; index += 1) sink.write(warn(noisy));
    const dropped = state.core.dropped;
    sink.write(warn(noisy));
    expect(unknownOf(state)).toHaveLength(5);
    expect(state.core.dropped).toBe(dropped);

    sink.write(warn("assets: texture is not loaded yet"));
    expect(unknownOf(state)).toHaveLength(6);

    kit.sessions.end("ok");
    kit.sessions.begin();
    sink.write(warn(noisy));
    expect(unknownOf(state)).toEqual([{ event: noisy }]);
  });

  // Bug: entries with no usable event escape the cap, or a flood of distinct events grows the
  // count map without a bound.
  it("entries with no usable event share one count of 5; the 33rd distinct event goes without it", () => {
    const unnamed = withSink();
    for (let index = 0; index < 6; index += 1) unnamed.sink.write(warn(`{${index}}`));
    expect(unknownOf(unnamed.state)).toEqual([{}, {}, {}, {}, {}]);

    const { sink, state } = withSink();
    for (let index = 0; index < 33; index += 1) sink.write(warn(`event ${index}`));
    const events = unknownOf(state);
    expect(events.slice(0, 32)).toEqual(
      Array.from({ length: 32 }, (_, index) => ({ event: `event ${index}` }))
    );
    expect(events[32]).toEqual({});

    // The 33rd event took one of the five records of the entries without a usable event.
    for (let index = 0; index < 5; index += 1) sink.write(warn(`{${index}}`));
    expect(unknownOf(state)).toHaveLength(37);
  });
});

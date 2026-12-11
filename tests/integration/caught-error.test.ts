// Incident 2026-12-11, end to end: the engine catches an exception and logs it; the game plugin's
// log sink makes the record; the server plugin, unchanged since package 0.0.6, takes the packet
// through the real ingest path of a local D1 and the hourly rollup; `issues.list` shows the issue.
import { describe, expect, it } from "vitest";
import { realLog } from "../../src/plugins/game/__tests__/fixtures/log";
import { started } from "../../src/plugins/game/__tests__/fixtures/scope";
import { createLogSink } from "../../src/plugins/game/records/sink";
import {
  at,
  bench,
  packet,
  playerA,
  project,
  record,
  rows,
  send
} from "../../src/plugins/server/__tests__/integration/harness";
import { reader } from "../../src/plugins/server/__tests__/integration/read-bench";
import type { Packet, PacketRecord } from "../../src/protocol";

/**
 * The records the game plugin buffers when the engine logs a caught exception as it does in
 * `reconcile.ts`: `ctx.log.error("ui:root-failed", { root }, asError(error))`, through the real
 * logger of `@moku-labs/common`.
 *
 * @param error - The exception the engine caught.
 * @returns The records after the session start.
 */
function caughtByEngine(error: Error): PacketRecord[] {
  const { scope, kit, state } = started();
  state.core.screen = "panorama";
  const log = realLog();
  log.addSink(createLogSink(scope, kit));

  log.error("ui:root-failed", { root: "episode6" }, error);

  return state.records.buffer.filter(({ name }) => !name.startsWith("session."));
}

describe("a caught engine exception, from the log to the problems", { timeout: 30_000 }, () => {
  // Bug: the record the game makes is refused, quarantined or stored without its text by the
  // server, or the rollup builds no issue from it, so the problems page stays empty.
  it("is accepted with every field, becomes one issue named by the log event, and issues.get returns it as handled", async () => {
    const error = new Error("Cannot read properties of undefined (reading 'width')");
    const records = caughtByEngine(error);
    expect(records.map(({ name }) => name)).toEqual(["error.exception"]);

    const test = await bench();
    at("2026-12-11T19:41:00Z");
    const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
    const answer = await send(test, packet("p-1", playerA, { records: [start, ...records] }));
    expect(answer.body.status).toBe("accepted");
    const [stored] = await rows<{ body: string }>(test.game, "SELECT body FROM packets");
    const body: Packet = JSON.parse(stored?.body ?? "{}");
    expect(body.records.slice(1)).toEqual(records);

    await test.app.analytics.rollup.hourly(test.env);
    const list = await test.app.analytics.read.issues.list(test.env, reader, {
      project,
      range: { from: "2026-12-11", to: "2026-12-11" },
      sort: "last"
    });
    if (!list.ok) throw new Error(`refused ${list.status} ${list.error}`);
    expect(list.value.rows).toHaveLength(1);
    expect(list.value.rows[0]).toMatchObject({
      type: "ui:root-failed",
      message: error.message,
      screen: "panorama",
      status: "new",
      days: [{ day: "2026-12-11", count: 1 }]
    });

    const got = await test.app.analytics.read.issues.get(test.env, reader, {
      project,
      issue: list.value.rows[0]?.id ?? ""
    });
    if (!got.ok) throw new Error(`refused ${got.status} ${got.error}`);
    expect(got.value.sample?.record).toMatchObject({
      name: "error.exception",
      by: "log",
      a: { type: "ui:root-failed", handled: true, stack: error.stack }
    });
    expect(JSON.stringify(got.value)).not.toContain("episode6");
  });
});

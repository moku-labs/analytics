/* oxlint-disable unicorn/no-null -- `commit: null` of a row is the wire value under test */
// The build and the commit of a row (change 2026-12-12-session-state-and-build): `records.search`,
// `players.history` and the sample of `issues.get` read both from the stored packet body, and the
// session rows show the state as the game sent it. Every packet goes through the real ingest path
// of a local D1; nothing is read from a column, so no migration is behind it.
import { describe, expect, it } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import { errorRecord } from "./errors-kit";
import { at, type Bench, bench, packet, playerA, project, record, rows, send } from "./harness";
import { keysOf, reader, readHttp } from "./read-bench";

const game = `/v1/read/projects/${project}`;
const startText = "L12 X15 E05:4/tea";
const endText = "L13 X2 E05:5/tea";
const frames = ["f (https://g.test/a.js:1:1)"];
const dirtyBuild = 202_612_121_530;

/** One row of `records.search` or `players.history`, the keys this test reads. */
type Row = {
  packet: string;
  build: number;
  commit: string | null;
  record: PacketRecord;
};

/** The three pairs of build and commit the packets carry. */
const expected = {
  "p-clean": { build: 31, commit: "a1b2c3d" },
  "p-dirty": { build: dirtyBuild, commit: "a1b2c3d-dirty" },
  "p-old": { build: 31, commit: null }
} as const;

/** The packet of `playerA` with these records: a start, an error, an end, with the state texts. */
function sessionPacket(
  id: string,
  error: PacketRecord,
  from: Partial<Packet["from"]>,
  withState = true
): Packet {
  const base = packet(id, playerA);
  return {
    ...base,
    sentAfter: 100,
    session: { id: `s-${id}`, sample: 1 },
    from: { ...base.from, ...from },
    records: [
      record(
        "session.start",
        { firstScreenMs: 2100, clock: "server", ...(withState ? { state: startText } : {}) },
        0
      ),
      error,
      record(
        "session.end",
        {
          status: "exited",
          screen: "board",
          seconds: 60,
          ...(withState ? { state: endText } : {})
        },
        60
      )
    ]
  };
}

/** The three packets: a clean commit, a dirty one with a long build, and one with no commit. */
function threePackets(withExtras = true): Packet[] {
  return [
    sessionPacket(
      "p-clean",
      errorRecord("TypeError", "x is undefined", frames),
      withExtras ? { commit: "a1b2c3d" } : {},
      withExtras
    ),
    sessionPacket(
      "p-dirty",
      errorRecord("ReferenceError", "y is not defined", frames),
      withExtras ? { commit: "a1b2c3d-dirty", build: dirtyBuild } : { build: dirtyBuild },
      withExtras
    ),
    sessionPacket("p-old", errorRecord("RangeError", "z is out of range", frames), {}, withExtras)
  ];
}

/** A bench at 2026-12-05 10:00 where each packet was sent and accepted. */
async function sent(packets: Packet[]): Promise<Bench> {
  const test = await bench();
  at("2026-12-05T10:00:00Z");
  for (const each of packets) {
    const answer = await send(test, each);
    expect(answer.body).toMatchObject({ status: "accepted" });
  }
  return test;
}

/** The rows of `players.history` of `playerA`, as admin. */
async function historyRows(test: Bench): Promise<Row[]> {
  const answer = await readHttp(test, "admin", `${game}/players/history`, { player: playerA });
  expect(answer.status).toBe(200);
  return (answer.body as { rows: Row[] }).rows;
}

/** The pair of build and commit of a row. */
function pairOf(row: Row): { build: number; commit: string | null } {
  return { build: row.build, commit: row.commit };
}

describe("the build and the commit of a row", { timeout: 60_000 }, () => {
  // Catches a `records.search` row with no build or commit, both read from the wrong packet, a
  // commit that is `undefined` or missing for a packet stored without one, and a dirty mark lost.
  it("records.search: every row carries the build and the commit of its packet, and null for a packet stored without a commit", async () => {
    const test = await sent(threePackets());
    const answer = await readHttp(test, "dev", `${game}/records`, {
      range: { from: "2026-12-05", to: "2026-12-05" }
    });
    expect(answer.status).toBe(200);
    const found = (answer.body as { rows: Row[] }).rows;
    expect(found.map(row => row.packet).toSorted()).toEqual(["p-clean", "p-dirty", "p-old"]);
    for (const row of found) {
      expect(pairOf(row)).toEqual(expected[row.packet as keyof typeof expected]);
    }
    expect(keysOf(found.find(row => row.packet === "p-old") ?? {})).toContain("commit");
  });

  // Catches a history row without the pair (the session rows, the error row, any), the same pair on
  // every row of a packet, and a state that is cut, changed or left out on the way to the console.
  it("players.history: every row carries build and commit, and the session rows carry the state as sent", async () => {
    const test = await sent(threePackets());
    const found = await historyRows(test);
    expect(found).toHaveLength(9);
    for (const row of found) {
      expect(pairOf(row)).toEqual(expected[row.packet as keyof typeof expected]);
    }
    const clean = found.filter(row => row.packet === "p-clean");
    const start = clean.find(row => row.record.name === "session.start");
    const end = clean.find(row => row.record.name === "session.end");
    expect(start?.record.a.state).toBe(startText);
    expect(end?.record.a.state).toBe(endText);
    expect(JSON.stringify(found)).not.toContain(playerA);
  });

  // Catches a sample without the pair, the pair of another packet, and a sample key list that is
  // not the four: the issue of `p-old` has only that packet, so its commit must read `null`.
  it("issues.get: the sample carries the build and the commit of its packet, null when the packet has no commit", async () => {
    const test = await sent(threePackets());
    await test.app.analytics.rollup.hourly(test.env);
    const issues = await rows<{ issue: number; type: string }>(
      test.game,
      "SELECT issue, type FROM issues ORDER BY type"
    );
    expect(issues.map(each => each.type)).toEqual(["RangeError", "ReferenceError", "TypeError"]);
    const samples: Record<string, unknown> = {};
    for (const each of issues) {
      const got = await test.app.analytics.read.issues.get(test.env, reader, {
        project,
        issue: String(each.issue)
      });
      if (!got.ok) throw new Error(`refused ${got.status} ${got.error}`);
      expect(keysOf(got.value.sample ?? {})).toEqual(["build", "commit", "record", "trail"]);
      samples[each.type] = got.value.sample;
    }
    expect(samples.TypeError).toMatchObject(expected["p-clean"]);
    expect(samples.ReferenceError).toMatchObject(expected["p-dirty"]);
    expect(samples.RangeError).toMatchObject(expected["p-old"]);
  });

  // Catches a `records.session` that rebuilds `from` and so loses the commit, and one that invents
  // a `commit` key for a packet stored without one.
  it("records.session returns the stored packet with from.commit when it was sent and without the key when it was not", async () => {
    const test = await sent(threePackets());
    const fromOf = async (id: string) => {
      const answer = await readHttp(test, "dev", `${game}/packets/${id}`);
      expect(answer.status).toBe(200);
      return (answer.body as { from: Record<string, unknown> }).from;
    };
    const clean = await fromOf("p-clean");
    const dirty = await fromOf("p-dirty");
    const old = await fromOf("p-old");
    expect(clean.commit).toBe("a1b2c3d");
    expect(dirty.commit).toBe("a1b2c3d-dirty");
    expect(old).not.toHaveProperty("commit");
  });

  // Catches an ingest that refuses a packet over a bad commit, or stores the bad text as it came:
  // the commit is left out, the packet stays, and the rows read null.
  it("ingest accepts a packet whose commit is not a commit and stores it without one", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const bad = sessionPacket("p-bad", errorRecord("TypeError", "x", frames), {
      commit: "A1B2C3D"
    });
    const accepted = await send(test, bad);
    expect(accepted.body).toMatchObject({ status: "accepted" });
    const answer = await readHttp(test, "dev", `${game}/packets/p-bad`);
    expect((answer.body as { from: object }).from).not.toHaveProperty("commit");
    expect(answer.text).not.toContain("A1B2C3D");
    const found = await historyRows(test);
    expect(found.length).toBeGreaterThan(0);
    for (const row of found) expect(pairOf(row)).toEqual({ build: 31, commit: null });
  });

  // Catches a bad state that quarantines the packet when the project's switches say quarantine, one
  // that is stored as it came (too long, a bad character), and a record that is lost with it.
  it("ingest accepts a packet whose state is too long or has a bad character and stores the record without it", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await test.shared
      .prepare("UPDATE projects SET switches = ?")
      .bind(
        JSON.stringify({
          unknownName: "quarantine",
          unknownField: "quarantine",
          wrongType: "quarantine"
        })
      )
      .run();
    const base = sessionPacket("p-bad", errorRecord("TypeError", "x", frames), {}, false);
    const [start, error, end] = base.records;
    if (!start || !error || !end) throw new Error("the packet has three records");
    const answer = await send(test, {
      ...base,
      records: [
        { ...start, a: { ...start.a, state: "a".repeat(161) } },
        error,
        { ...end, a: { ...end.a, state: "L1_X" } }
      ]
    });
    expect(answer.body.status).toBe("accepted");
    const found = await historyRows(test);
    const first = found.find(row => row.record.name === "session.start");
    const last = found.find(row => row.record.name === "session.end");
    expect(first?.record.a).toEqual({ firstScreenMs: 2100, clock: "server" });
    expect(last?.record.a).toEqual({ status: "exited", screen: "board", seconds: 60 });
  });

  // Catches a state or a commit that reaches a metric cell: the cells of the same three packets
  // sent with and without them are the same rows, and no key column holds either text.
  it("a state and a commit make no metric row", async () => {
    const tables = ["metrics", "metrics_detail", "counters"];
    const cellsOf = async (test: Bench) => {
      await test.app.analytics.rollup.hourly(test.env);
      const found: Record<string, unknown[]> = {};
      for (const table of tables) {
        const stored = await rows(test.game, `SELECT * FROM ${table}`);
        found[table] = stored.map(row => JSON.stringify(row)).toSorted();
      }
      return found;
    };
    const withBoth = await cellsOf(await sent(threePackets()));
    const without = await cellsOf(await sent(threePackets(false)));
    expect(withBoth.metrics?.length).toBeGreaterThan(0);
    expect(withBoth).toEqual(without);
    const text = JSON.stringify(withBoth);
    for (const never of ["a1b2c3d", "L12", "E05"]) expect(text).not.toContain(never);
  });
});

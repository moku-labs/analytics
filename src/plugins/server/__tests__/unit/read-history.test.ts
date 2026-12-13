/* oxlint-disable unicorn/no-null -- `held: null` of a row and `range: null` of a page are the wire values under test */
// The rows of `players.history` (`kindOf`, `historyRows`) and its answer over a fake players
// module (`historyOf`): which records are rows (the `session.*`, `purchase.*`, `economy.*`,
// `error.*`, `progress.*` and `game.*` ones), their order, their columns and time, and the
// refusals the module's answer maps to.
import { describe, expect, expectTypeOf, it } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { families } from "../../../../protocol";
import type { ReadScope } from "../../read/guard";
import { historyKinds, historyOf, historyRows, kindOf } from "../../read/history";
import type { HistoryInput, HistoryPage, ReadPlayersApi } from "../../read/types";
import type { HeldPacket, PlayersModule, PlayerTrail, ReadResult } from "../../types";

const player = "Qm3x0c1bq7yJfT2aV9dKzA";

/** A record of a name, at `t` seconds, of a severity. */
function record(name: string, t = 10, sev: PacketRecord["sev"] = "info"): PacketRecord {
  return { name, t, sev, by: "app", a: {} };
}

/** A held packet with its records, received at `receivedAt`, with `held` when given. */
function held(
  id: number,
  records: PacketRecord[],
  options: { held?: number; receivedAt?: number } = {}
): HeldPacket {
  return {
    id,
    day: "2026-12-05",
    version: "1.0.3",
    platform: "android",
    os: "14",
    device: "SM-A266B",
    ramGb: 4,
    session: `s-${id}`,
    packet: {
      packet: `p-${id}`,
      schema: "1-0-0",
      sentAfter: 100,
      ...(options.held === undefined ? {} : { held: options.held }),
      from: {
        game: "memory-missing",
        version: "1.0.3",
        build: 31,
        platform: "android",
        os: "14",
        device: "SM-A266B",
        ramGb: 4,
        locale: "ru",
        region: "UA"
      },
      session: { id: `s-${id}`, sample: 1 },
      records,
      dropped: 0,
      receivedAt: options.receivedAt ?? 1_765_000_000_000
    }
  };
}

/** The `[packet, name]` pairs of rows, in order. */
function pairsOf(rows: readonly { packet: string; record: { name: string } }[]): string[][] {
  return rows.map(row => [row.packet, row.record.name]);
}

/** A member of the fake players module that `players.history` must not call. */
function unused(): never {
  throw new Error("not used by players.history");
}

/** A players module whose `history` answers `answer` and records its arguments. */
function playersAnswering(answer: PlayerTrail | "bad-cursor" | undefined) {
  const calls: unknown[][] = [];
  const players: PlayersModule = {
    isTooLong: unused,
    uniqueRows: unused,
    unique: unused,
    get: unused,
    export: unused,
    delete: unused,
    history: async (...parameters) => {
      calls.push(parameters);
      return answer;
    }
  };
  return { players, calls };
}

const database = {} as unknown as D1Database;
const scope = { database } as unknown as ReadScope;

describe("players.history: the rows", () => {
  // Catches a kind that is left out (an info-level session, purchase, economy, error or progress
  // record, a free game event), a family that gets in (offer, perf, log, support), a name with no
  // `.` read as its own kind, a dotted game event name given no kind, and a filter by severity.
  it("history rows: session, purchase, economy, error, progress and game records only, each with its kind, whatever the severity", () => {
    const kindsKept = new Set(["session", "purchase", "economy", "error", "progress", "game"]);
    const expected: Record<string, string | undefined> = {};
    for (const name of Object.keys(families)) {
      const family = name.slice(0, name.indexOf("."));
      expected[name] = kindsKept.has(family) ? family : undefined;
      expect(kindOf(name), name).toBe(expected[name]);
    }
    expect(kindOf("game.album.packOpened")).toBe("game");
    expect(kindOf("game.taskDone")).toBe("game");
    expect(kindOf("log.unknown")).toBeUndefined();
    expect(kindOf("session")).toBeUndefined();
    expect(kindOf("purchase")).toBeUndefined();
    expect(kindOf("game")).toBeUndefined();

    const severities: PacketRecord["sev"][] = ["debug", "info", "warn", "error", "fatal"];
    const names = [...Object.keys(families), "game.album.packOpened"];
    expected["game.album.packOpened"] = "game";
    const records = names.map((name, index) =>
      record(name, index, severities[index % severities.length])
    );
    const rows = historyRows([held(1, records)], historyKinds);
    const kept = names.filter(name => expected[name] !== undefined);
    expect(rows.map(row => row.record.name).toSorted()).toEqual(kept.toSorted());
    for (const row of rows) expect(row.kind).toBe(expected[row.record.name]);
    expect(new Set(rows.map(row => row.record.sev)).size).toBeGreaterThan(2);
  });

  // Catches packets put in another order, and records inside a packet in stored order (the oldest
  // first) when the answer is the newest first.
  it("history rows: packets in the order given and inside a packet the last record first", () => {
    const newer = held(9, [record("session.start", 0), record("purchase.done", 5)]);
    const older = held(4, [
      record("session.start", 0),
      record("economy.earn", 3),
      record("error.flow", 7)
    ]);
    expect(pairsOf(historyRows([newer, older], historyKinds))).toEqual([
      ["p-9", "purchase.done"],
      ["p-9", "session.start"],
      ["p-4", "error.flow"],
      ["p-4", "economy.earn"],
      ["p-4", "session.start"]
    ]);
  });

  // Catches a row that carries the `player` block or the id, a column of the packet that is
  // missing or taken from the wrong place, and a time of the record that is not the formula of
  // `records.search`, with `held` and without it.
  it("history rows: a row has the columns of its packet and the time of its record, and no player block", () => {
    const exact = held(7, [record("purchase.done", 8)], {
      held: 30,
      receivedAt: 1_765_000_100_000
    });
    exact.packet.player = { id: player };
    const rough = held(6, [record("economy.spend", 40.5)], { receivedAt: 1_765_000_000_000 });
    const rows = historyRows([exact, rough], historyKinds);
    expect(JSON.stringify(rows)).not.toContain(player);
    for (const row of rows) {
      expect(Object.keys(row).toSorted()).toEqual([
        "at",
        "atExact",
        "build",
        "commit",
        "day",
        "device",
        "held",
        "index",
        "issue",
        "kind",
        "os",
        "packet",
        "platform",
        "ramGb",
        "receivedAt",
        "record",
        "sentAfter",
        "session",
        "version"
      ]);
    }
    expect(rows[0]).toEqual({
      kind: "purchase",
      day: "2026-12-05",
      version: "1.0.3",
      build: 31,
      commit: null,
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      session: "s-7",
      packet: "p-7",
      receivedAt: 1_765_000_100_000,
      sentAfter: 100,
      held: 30,
      at: 1_765_000_100_000 - 30_000 - 92_000,
      atExact: true,
      index: 0,
      issue: null,
      record: record("purchase.done", 8)
    });
    expect(rows[1]).toMatchObject({
      kind: "economy",
      packet: "p-6",
      held: null,
      at: 1_765_000_000_000 - 59_500,
      atExact: false
    });
  });

  // Catches a `kinds` filter that is ignored, inverted, or keeps a kind by a prefix of its name.
  it("history rows: kinds keeps the kinds named", () => {
    const packet = held(3, [
      record("session.start", 0),
      record("economy.spend", 2),
      record("purchase.done", 4),
      record("error.exception", 6),
      record("session.end", 9)
    ]);
    expect(pairsOf(historyRows([packet], ["purchase", "error"]))).toEqual([
      ["p-3", "error.exception"],
      ["p-3", "purchase.done"]
    ]);
    expect(pairsOf(historyRows([packet], ["session"]))).toEqual([
      ["p-3", "session.end"],
      ["p-3", "session.start"]
    ]);
    expect(historyRows([packet], ["economy"]).map(row => row.kind)).toEqual(["economy"]);
  });
});

describe("players.history: the answer", () => {
  // Catches a "bad-cursor" or an unknown id answered as a page, a cursor key written as
  // `undefined` on the last page, a page that does not pass the module's `more` and cursor on, and
  // a call that hands the module another id or cursor.
  it("historyOf: a players module that answers bad-cursor is 400 bad-input, undefined is 404 not-found, and a trail with no cursor gives a page with no cursor key", async () => {
    const input = { project: "mm7k2", player, cursor: "52" };
    const bad = playersAnswering("bad-cursor");
    expect(await historyOf(bad.players, input, scope)).toEqual({
      ok: false,
      status: 400,
      error: "bad-input"
    });
    expect(bad.calls).toEqual([[database, player, "52"]]);
    expect(await historyOf(playersAnswering(undefined).players, input, scope)).toEqual({
      ok: false,
      status: 404,
      error: "not-found"
    });

    const packets = [held(2, [record("session.start", 0), record("perf.summary", 9)])];
    const last = await historyOf(
      playersAnswering({ range: null, packets, more: false }).players,
      { project: "mm7k2", player },
      scope
    );
    expect(last.ok).toBe(true);
    if (!last.ok) return;
    expect(Object.keys(last.value).toSorted()).toEqual(["more", "range", "rows"]);
    expect(last.value).toMatchObject({ range: null, more: false });
    expect(pairsOf(last.value.rows)).toEqual([["p-2", "session.start"]]);

    const span = { from: "2026-12-03", to: "2026-12-05" };
    const going = await historyOf(
      playersAnswering({ range: span, packets, more: true, cursor: "52" }).players,
      { project: "mm7k2", player, kinds: ["error"] },
      scope
    );
    expect(going).toEqual({
      ok: true,
      value: { rows: [], more: true, cursor: "52", range: span }
    });
  });
});

describe("players.history: the types a console calls with", () => {
  // Catches an input that takes the id as `id` (the key of `players.get`), an unknown kind let
  // through, and an answer whose day span is named `days` (a list of days in `players.get`) or
  // `held` (the wait of a row), or widened to `any`.
  it("ReadPlayersApi.history takes the id as player and known kinds only, and answers range, not days nor a page-level held", () => {
    type Input = Parameters<ReadPlayersApi["history"]>[2];
    type Answer = Awaited<ReturnType<ReadPlayersApi["history"]>>;
    expectTypeOf<Input>().toEqualTypeOf<HistoryInput>();
    const takes = (input: Input) => input;
    // @ts-expect-error -- the exact id is `player` here; `id` is the key of players.get
    takes({ project: "mm7k2", id: player });
    // @ts-expect-error -- `log` is not a history kind
    takes({ project: "mm7k2", player, kinds: ["log"] });
    expectTypeOf<Answer>().toEqualTypeOf<ReadResult<HistoryPage>>();
    expectTypeOf<HistoryPage["range"]>().toEqualTypeOf<{ from: string; to: string } | null>();
    expectTypeOf<HistoryPage>().not.toHaveProperty("days");
    expectTypeOf<HistoryPage>().not.toHaveProperty("held");
  });
});

/* oxlint-disable unicorn/no-null -- an unmapped issue reads SQL NULL for its file and line */
import { describe, expect, it } from "vitest";
import { compileMap } from "../../../../cli/sourcemaps";
import type { Packet } from "../../../../protocol";
import { buildKey, errorRecord, fixtureMap, upload, uploadRequest } from "./errors-kit";
import { at, type Bench, bench, nightsDone, packet, record, rows, send } from "./harness";

const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);

/** Three frames of the fixture map's generated file `file`: two on line 1, one on line 2. */
function mapped(file: string): string[] {
  return [
    `flip (https://g.test/assets/${file}:1:1789)`,
    `flip (https://g.test/assets/${file}:1:1056)`,
    `https://g.test/assets/${file}:2:1`
  ];
}

/** One packet of a build with error records. */
function errorPacket(id: string, build: number, errors: Packet["records"]): Packet {
  const base = packet(id);
  const version = build === 31 ? "1.0.3" : "1.0.4";
  return { ...base, from: { ...base.from, build, version }, records: [start, ...errors] };
}

/** The issue id of each raw fingerprint, keyed by the raw's error type and message. */
async function issueOf(test: Bench): Promise<Record<string, number | null>> {
  const raws = await rows<{ type: string; message: string; build: number; issue: number | null }>(
    test.game,
    "SELECT type, message, build, issue FROM issue_raw ORDER BY build, type, message"
  );
  return Object.fromEntries(
    raws.map(raw => [`${raw.build} ${raw.type} ${raw.message}`, raw.issue])
  );
}

describe("issues", () => {
  // Catches grouping by raw frames (every build would be a new issue), mapped errors grouped by
  // their minified message, mapped frames of another build read with the wrong map, and unmapped
  // errors split by their stacks.
  it("issues: two raw fingerprints whose mapped top frames are equal become one issue; unmapped, type and message group them", async () => {
    const test = await bench({ bucket: true, buildKey });
    at("2026-12-05T10:00:00Z");
    const compiled = compileMap(fixtureMap);
    const first = await upload(test, uploadRequest(31, "game.js", compiled));
    const second = await upload(test, uploadRequest(32, "game.v2.js", compiled));
    expect([first.status, second.status]).toEqual([200, 200]);
    await send(
      test,
      errorPacket("p-1", 31, [
        errorRecord("TypeError", "x is undefined", mapped("game.js")),
        errorRecord("RangeError", "bad index", ["q (https://g.test/vendor.js:1:5)"])
      ])
    );
    await send(
      test,
      errorPacket("p-2", 32, [
        // The minifier of build 32 named the variable `e`: only the mapped frames join them.
        errorRecord("TypeError", "e is undefined", mapped("game.v2.js")),
        errorRecord("RangeError", "bad index", ["r (https://g.test/vendor.v2.js:7:9)"]),
        errorRecord("RangeError", "bad length", ["r (https://g.test/vendor.v2.js:7:9)"])
      ])
    );
    // Yesterday's night is done: the run keeps no calls for it and resolves every raw fingerprint.
    await nightsDone(test.game, "2026-12-04");
    const report = await test.app.analytics.rollup.hourly(test.env);
    expect(report.games[0]?.note).toBe("");

    const issueIds = await issueOf(test);
    expect(Object.keys(issueIds)).toHaveLength(5);
    expect(issueIds["31 TypeError x is undefined"]).toBe(issueIds["32 TypeError e is undefined"]);
    expect(issueIds["31 RangeError bad index"]).toBe(issueIds["32 RangeError bad index"]);
    expect(new Set(Object.values(issueIds)).size).toBe(3);
    expect(Object.values(issueIds)).not.toContain(null);

    const issues = await rows(
      test.game,
      "SELECT type, message, frame, file, line, mapped, sessions, first_version, last_version, status FROM issues ORDER BY issue"
    );
    expect(issues).toEqual([
      {
        type: "TypeError",
        message: "x is undefined",
        frame: "board.ts:256",
        file: "src/board.ts",
        line: 256,
        mapped: 1,
        sessions: 2,
        first_version: "1.0.3",
        last_version: "1.0.4",
        status: "new"
      },
      {
        type: "RangeError",
        message: "bad index",
        frame: "    at q (https://g.test/vendor.js:1:5)",
        file: null,
        line: null,
        mapped: 0,
        sessions: 2,
        first_version: "1.0.3",
        last_version: "1.0.4",
        status: "new"
      },
      {
        type: "RangeError",
        message: "bad length",
        frame: "    at r (https://g.test/vendor.v2.js:7:9)",
        file: null,
        line: null,
        mapped: 0,
        sessions: 1,
        first_version: "1.0.4",
        last_version: "1.0.4",
        status: "new"
      }
    ]);
    const days = await rows(
      test.game,
      "SELECT issue, day, version, device, screen, count FROM issue_days ORDER BY issue, version"
    );
    expect(days.map(day => (day as { count: number }).count)).toEqual([1, 1, 1, 1, 1]);
    // Two uploads, two ingests and an hourly run over a local D1 and R2, beside other files.
  }, 20_000);

  // Catches a fixed issue that never comes back, one that comes back for an old build still in
  // use, and an ignored issue the server reopens.
  it("issues: a fixed issue seen in a newer version has status returned; an ignored one keeps ignored", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const same = ["f (https://g.test/a.js:1:1)"];
    await send(
      test,
      errorPacket("p-1", 31, [
        errorRecord("TypeError", "a", same),
        errorRecord("TypeError", "b", same),
        errorRecord("TypeError", "c", same)
      ])
    );
    await test.app.analytics.rollup.hourly(test.env);
    await test.game.batch([
      test.game.prepare("UPDATE issues SET status = 'fixed' WHERE message IN ('a', 'c')"),
      test.game.prepare("UPDATE issues SET status = 'ignored' WHERE message = 'b'")
    ]);

    await send(test, errorPacket("p-2", 31, [errorRecord("TypeError", "a", same)]));
    await test.app.analytics.rollup.hourly(test.env);
    const statusOf = async () => {
      const found = await rows<{ message: string; status: string; last_version: string }>(
        test.game,
        "SELECT message, status, last_version FROM issues"
      );
      return Object.fromEntries(
        found.map(row => [row.message, `${row.status} ${row.last_version}`])
      );
    };
    expect(await statusOf()).toEqual({ a: "fixed 1.0.3", b: "ignored 1.0.3", c: "fixed 1.0.3" });

    // "a" and "b" come back with the same stack (the same raw fingerprint), "c" with a new one.
    await send(
      test,
      errorPacket("p-3", 32, [
        errorRecord("TypeError", "a", same),
        errorRecord("TypeError", "b", same),
        errorRecord("TypeError", "c", ["f (https://g.test/a.v2.js:3:3)"])
      ])
    );
    await test.app.analytics.rollup.hourly(test.env);
    expect(await statusOf()).toEqual({
      a: "returned 1.0.4",
      b: "ignored 1.0.4",
      c: "returned 1.0.4"
    });
    // Three ingests and three hourly runs over a local D1, beside other files.
  }, 20_000);
});

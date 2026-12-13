/* oxlint-disable unicorn/no-null -- `null` is the id of a record with no issue, the value under test */
// `issuesOf`: the issue id of each record of a stored packet, from the two texts a packet
// statement reads (the `errors` column and the raw → issue object). Both texts are made the way the
// server makes them: the entries by `factsOf`, as ingest stores them, the object as JSON.
import { describe, expect, it } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { defineSchema, factsOf, limits } from "../../../../protocol";
import { issuesOf } from "../../read/records";
import type { IssueLinks, StoredPacket } from "../../types";

const schema = defineSchema({ version: "1-0-0", game: "memory-missing" });

/** An `error.exception` record with a V8 stack: the message line first, then the frames. */
function error(type: string, message: string, frames: string[]): PacketRecord {
  const stack = [`${type}: ${message}`, ...frames.map(frame => `    at ${frame}`)].join("\n");
  return { name: "error.exception", t: 20, sev: "error", by: "board", a: { type, message, stack } };
}

const start: PacketRecord = { name: "session.start", t: 0, sev: "info", by: "app", a: {} };

/** A stored packet with these records. */
function stored(records: PacketRecord[]): StoredPacket {
  return {
    packet: "p-7f3a",
    schema: "1-0-0",
    sentAfter: 100,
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
    session: { id: "s-91c2", sample: 1 },
    records,
    dropped: 0,
    receivedAt: 1_765_000_000_000
  };
}

/** The error entries of a packet, as `factsOf` makes them and ingest stores them. */
function entriesOf(packet: StoredPacket) {
  return factsOf({ ...packet, player: { id: "p" } }, schema).errors;
}

/** The two texts of a packet whose entries are linked by `ids` (raw → issue number). */
function linksOf(packet: StoredPacket, ids: Record<string, unknown>): IssueLinks {
  return { errors: JSON.stringify(entriesOf(packet)), issues: JSON.stringify(ids) };
}

const errorA = error("TypeError", "x is undefined", ["f (a.js:1:1)", "g (a.js:2:2)"]);
const errorB = error("RangeError", "bad index", ["q (a.js:7:9)"]);

describe("issuesOf", () => {
  // Catches an id given by position in the entry list, one id for the whole packet, a fingerprint
  // worked out again from the record (the fifth record would get `null`: its deeper frames differ),
  // an id on a warn record with an error's fields, and a number where the contract says string.
  it("issuesOf gives each error record the id of its entry and null to every other record", () => {
    const warn: PacketRecord = { ...errorA, name: "log.unknown", sev: "warn" };
    const again = error("TypeError", "x is undefined", ["f (a.js:1:1)", "h (b.js:9:9)"]);
    const packet = stored([start, errorA, warn, errorB, again]);
    const [entryA, entryB] = entriesOf(packet);
    const links = linksOf(packet, { [entryA?.raw ?? ""]: 7, [entryB?.raw ?? ""]: 9 });
    expect(issuesOf(packet, links)).toEqual([null, "7", null, "9", "7"]);
  });

  // Catches a cap that is only in SQL: the rule "past the cap is null" would then depend on
  // whether two entries share a raw fingerprint.
  it("issuesOf gives null to the record of the entry past limits.errors, even when its raw is linked", () => {
    const errors = Array.from({ length: limits.errors + 1 }, (_, index) =>
      error(`E${index}Error`, "boom", ["f (a.js:1:1)"])
    );
    const packet = stored([start, ...errors]);
    const entries = entriesOf(packet);
    expect(new Set(entries.map(entry => entry.raw)).size).toBe(limits.errors + 1);
    const ids = Object.fromEntries(entries.map((entry, index) => [entry.raw, index + 1]));
    const expected = [null, ...entries.map((_, index) => String(index + 1)).slice(0, -1), null];
    expect(issuesOf(packet, linksOf(packet, ids))).toEqual(expected);
  });

  // Catches one odd stored row that turns a whole page into an error (a throw), and an id rendered
  // as the text "null" or "0".
  it("issuesOf gives null to every record, and never throws, for absent, unreadable or odd texts and ids", () => {
    const packet = stored([start, errorA, errorB]);
    const [entryA, entryB] = entriesOf(packet);
    const rawA = entryA?.raw ?? "";
    const rawB = entryB?.raw ?? "";
    const good = linksOf(packet, { [rawA]: 7, [rawB]: 9 });
    const none = [null, null, null];
    const odd: (IssueLinks | undefined)[] = [
      undefined,
      { ...good, errors: null },
      { ...good, issues: null },
      { ...good, errors: "[{" },
      { ...good, issues: "not json" },
      { ...good, errors: "{}" },
      { ...good, issues: JSON.stringify([{ [rawA]: 7 }]) },
      // An array is no raw → issue object. Entries whose raws are the positions "0" and "1" would
      // find the ids of `[7, 9]` by index without the array guard.
      {
        errors: JSON.stringify(
          entriesOf(packet).map((entry, index) => ({ ...entry, raw: String(index) }))
        ),
        issues: "[7, 9]"
      }
    ];
    for (const links of odd) expect(issuesOf(packet, links), JSON.stringify(links)).toEqual(none);
    for (const id of [null, 0, 1.5, "7", -3, Number.MAX_SAFE_INTEGER + 2]) {
      const links = linksOf(packet, { [rawA]: id, [rawB]: id });
      expect(issuesOf(packet, links), String(id)).toEqual(none);
    }
  });

  // Catches one damaged entry that costs the other entries of the packet their ids, or an entry
  // without a raw that is matched anyway.
  it("issuesOf gives null to the record of an entry without a raw and keeps the ids of the other entries past an element that is not an object", () => {
    const packet = stored([start, errorA, errorB]);
    const [entryA, entryB] = entriesOf(packet);
    const { raw: rawA, ...withoutRaw } = entryA ?? { raw: "" };
    const links: IssueLinks = {
      errors: JSON.stringify([withoutRaw, "abc", entryB]),
      issues: JSON.stringify({ [rawA]: 7, [entryB?.raw ?? ""]: 9 })
    };
    expect(issuesOf(packet, links)).toEqual([null, null, "9"]);
  });
});

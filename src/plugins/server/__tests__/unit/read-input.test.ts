// What each read input accepts and what it refuses. A body the check lets through reaches the
// query as it is; the console is the only caller, but its form is not the contract.
/* oxlint-disable unicorn/no-null -- a JSON body can be `null`, and each check must refuse it */
import { describe, expect, it } from "vitest";
import {
  isAuditQuery,
  isBudgetInput,
  isControlInput,
  isFilters,
  isHealthQuery,
  isHistoryInput,
  isIssueInput,
  isIssueStatusInput,
  isIssuesQuery,
  isKeyInput,
  isMetricsQuery,
  isNothing,
  isPacketInput,
  isPlayerIdInput,
  isPlayerInput,
  isRange,
  isRangeInput,
  isRecordInput,
  isRecordsQuery,
  isRetentionInput,
  isSchemaRegistration,
  isSummaryInput,
  isUniqueQuery
} from "../../read/input";

const project = "mm7k2";
const range = { from: "2026-12-01", to: "2026-12-05" };
const player = "Qm3x0c1bq7yJfT2aV9dKzA";

describe("read input: ranges and filters", () => {
  // Catches a range that is not two real UTC days in order: a month 13, a day in text form of
  // another shape, a reversed pair, a value that is not an object, a day that is not text.
  it("a range is two days of the form YYYY-MM-DD with the first not after the last", () => {
    expect(isRange(range)).toBe(true);
    expect(isRange({ from: "2026-12-05", to: "2026-12-05" })).toBe(true);
    expect(isRange({ from: "2026-12-05", to: "2026-12-04" })).toBe(false);
    expect(isRange({ from: "2026-13-01", to: "2026-13-02" })).toBe(false);
    expect(isRange({ from: "2026-1-1", to: "2026-12-05" })).toBe(false);
    expect(isRange({ from: 20_261_201, to: "2026-12-05" })).toBe(false);
    expect(isRange({ from: "2026-12-01" })).toBe(false);
    expect(isRange("2026-12-01")).toBe(false);
    expect(isRange([range.from, range.to])).toBe(false);
    expect(isRange(null)).toBe(false);
  });

  // Catches a filter that takes a value of another type (a platform nobody ships, a number for a
  // country), an empty list (it would match everything or nothing by accident), and a week that is
  // not an ISO week.
  it("filters accept one value or a non-empty list of valid ones, and a real ISO week", () => {
    expect(isFilters(undefined)).toBe(true);
    expect(isFilters({})).toBe(true);
    expect(
      isFilters({
        version: ["1.0.3", "1.0.4"],
        platform: "ios",
        country: ["UA"],
        installWeek: "2026-W49"
      })
    ).toBe(true);
    expect(isFilters("android")).toBe(false);
    expect(isFilters(["android"])).toBe(false);
    expect(isFilters({ version: [] })).toBe(false);
    expect(isFilters({ version: [""] })).toBe(false);
    expect(isFilters({ platform: "tv" })).toBe(false);
    expect(isFilters({ platform: ["ios", "tv"] })).toBe(false);
    expect(isFilters({ country: 7 })).toBe(false);
    expect(isFilters({ installWeek: "2026-W54" })).toBe(false);
    expect(isFilters({ installWeek: 49 })).toBe(false);
  });

  // Catches an input with no project or an empty one, and a cursor of another type.
  it("a summary and a quarantine page name a project and a range, and the cursor is text", () => {
    expect(isSummaryInput({ project, range })).toBe(true);
    expect(isSummaryInput({ range })).toBe(false);
    expect(isSummaryInput({ project: "", range })).toBe(false);
    expect(isSummaryInput({ project, range: { from: "x", to: "y" } })).toBe(false);
    expect(isSummaryInput(undefined)).toBe(false);
    expect(isRangeInput({ project, range, cursor: "2026-12-04" })).toBe(true);
    expect(isRangeInput({ project, range, cursor: "" })).toBe(false);
    expect(isRangeInput({ project, range, cursor: 4 })).toBe(false);
  });
});

describe("read input: queries", () => {
  // Catches a metric asked by a group it does not have, a window nobody defined, and filters that
  // are wrong passing because only the group was checked.
  it("metrics.query: the metric's own groups, a known window, valid filters", () => {
    const base = { project, range, metric: "economy.spend" };
    expect(isMetricsQuery(base)).toBe(true);
    expect(isMetricsQuery({ ...base, by: ["currency"], window: "week" })).toBe(true);
    expect(isMetricsQuery({ ...base, by: ["device"] })).toBe(false);
    expect(isMetricsQuery({ ...base, by: "currency" })).toBe(false);
    expect(isMetricsQuery({ ...base, window: "year" })).toBe(false);
    expect(isMetricsQuery({ ...base, filters: { platform: "tv" } })).toBe(false);
    expect(isMetricsQuery({ ...base, metric: "" })).toBe(false);
    expect(isMetricsQuery({ project, range })).toBe(false);
    expect(isMetricsQuery({ project: "", range, metric: "economy.spend" })).toBe(false);
    expect(isMetricsQuery(7)).toBe(false);
  });

  // Catches a health query grouped by a third name or by three, a pair in the wrong order, a
  // missing group, and filters that are wrong.
  it("sessions.health: one known group or exactly day then version", () => {
    expect(isHealthQuery({ project, range, by: ["screen"] })).toBe(true);
    expect(isHealthQuery({ project, range, by: ["day", "version"] })).toBe(true);
    expect(isHealthQuery({ project, range, by: ["country"] })).toBe(false);
    expect(isHealthQuery({ project, range, by: ["version", "day"] })).toBe(false);
    expect(isHealthQuery({ project, range, by: ["day", "version", "device"] })).toBe(false);
    expect(isHealthQuery({ project, range, by: [] })).toBe(false);
    expect(isHealthQuery({ project, range, by: "day" })).toBe(false);
    expect(isHealthQuery({ project, range })).toBe(false);
    expect(isHealthQuery({ project, range, by: ["day"], filters: { platform: "tv" } })).toBe(false);
  });

  // Catches an issues query filtered by a column issues do not have (it would be ignored and read
  // as a filter that matched), a status the list does not know, a status that is not a list, and
  // an unknown sort.
  it("issues.list: version and platform filters only, listed statuses, a known sort", () => {
    const base = { project, range, sort: "last" };
    expect(isIssuesQuery(base)).toBe(true);
    expect(
      isIssuesQuery({ ...base, status: ["returned", "open"], filters: { version: "1.0.3" } })
    ).toBe(true);
    expect(isIssuesQuery({ ...base, filters: { country: "UA" } })).toBe(false);
    expect(isIssuesQuery({ ...base, filters: { installWeek: "2026-W49" } })).toBe(false);
    expect(isIssuesQuery({ ...base, filters: { platform: "tv" } })).toBe(false);
    expect(isIssuesQuery({ ...base, status: ["bogus"] })).toBe(false);
    expect(isIssuesQuery({ ...base, status: "open" })).toBe(false);
    expect(isIssuesQuery({ ...base, sort: "newest" })).toBe(false);
    expect(isIssuesQuery({ project, range })).toBe(false);
    expect(isIssuesQuery({ ...base, cursor: "" })).toBe(false);
  });

  // Catches a search with a severity below warn, a player id that is not the 22 characters of an
  // id (it would be bound into a query as it is), an empty name, and a cursor of another type.
  it("records.search: warn or error, an exact player id, text fields that are not empty", () => {
    expect(isRecordsQuery({ project, range })).toBe(true);
    expect(
      isRecordsQuery({
        project,
        range,
        sev: "error",
        name: "error.exception",
        by: "board",
        device: "SM-A1",
        player,
        cursor: "50"
      })
    ).toBe(true);
    expect(isRecordsQuery({ project, range, sev: "info" })).toBe(false);
    expect(isRecordsQuery({ project, range, player: "short" })).toBe(false);
    expect(isRecordsQuery({ project, range, name: "" })).toBe(false);
    expect(isRecordsQuery({ project, range, cursor: 5 })).toBe(false);
    expect(isRecordsQuery({ project, range, filters: { platform: "tv" } })).toBe(false);
  });

  // Catches a unique-players query with a reversed range, a flag that is not `true` (a `paid:
  // false` would read as "everyone"), a group the table has no cell for, and filters of the wrong
  // shape.
  it("players.unique: two days in order, true-only flags, one known group", () => {
    const base = { project, from: "2026-12-01", to: "2026-12-05" };
    expect(isUniqueQuery(base)).toBe(true);
    expect(
      isUniqueQuery({
        ...base,
        by: "country",
        filters: { paid: true, crashed: true, platform: ["ios"] }
      })
    ).toBe(true);
    expect(isUniqueQuery({ ...base, from: "2026-12-06" })).toBe(false);
    expect(isUniqueQuery({ project, from: "2026-12-01" })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: { paid: false } })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: { crashed: "yes" } })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: { version: [] } })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: { platform: "tv" } })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: { country: 5 } })).toBe(false);
    expect(isUniqueQuery({ ...base, filters: "paid" })).toBe(false);
    expect(isUniqueQuery({ ...base, by: "version" })).toBe(false);
  });

  // Catches an audit page with a cursor that is not a row id (it is bound into SQL), an empty
  // actor, and a range that is missing.
  it("audit.list: a range, optional actor and project text, a numeric row-id cursor", () => {
    expect(isAuditQuery({ range })).toBe(true);
    expect(isAuditQuery({ range, actor: "a@b.c", project, cursor: "120" })).toBe(true);
    expect(isAuditQuery({ range, cursor: "12x" })).toBe(false);
    expect(isAuditQuery({ range, cursor: 12 })).toBe(false);
    expect(isAuditQuery({ range, actor: "" })).toBe(false);
    expect(isAuditQuery({ range, project: 7 })).toBe(false);
    expect(isAuditQuery({ actor: "a@b.c" })).toBe(false);
    expect(isAuditQuery(null)).toBe(false);
  });
});

describe("read input: the set-methods and the by-id methods", () => {
  // Catches a control that takes a sample of 0 or a fraction (a division by zero in the ingest), a
  // collect that is not a boolean, an `off` list with an empty name, and a body with no control.
  it("projects.setControl: collect a boolean, sample a whole number of 1 or more, off a list of names", () => {
    expect(isControlInput({ project, control: {} })).toBe(true);
    expect(isControlInput({ project, control: { collect: false, sample: 4, off: ["perf"] } })).toBe(
      true
    );
    expect(isControlInput({ project })).toBe(false);
    expect(isControlInput({ project, control: [] })).toBe(false);
    expect(isControlInput({ project, control: { collect: "yes" } })).toBe(false);
    expect(isControlInput({ project, control: { sample: 0 } })).toBe(false);
    expect(isControlInput({ project, control: { sample: 1.5 } })).toBe(false);
    expect(isControlInput({ project, control: { off: [""] } })).toBe(false);
  });

  // Catches a budget of 0, a fraction or a text, and a retention term of the same kinds; the
  // archive flag may be true here, the method refuses it.
  it("projects.setBudget and projects.setRetention: whole numbers of 1 or more, a boolean archive", () => {
    expect(isBudgetInput({ project, budget: 1 })).toBe(true);
    expect(isBudgetInput({ project, budget: 0 })).toBe(false);
    expect(isBudgetInput({ project, budget: 2.5 })).toBe(false);
    expect(isBudgetInput({ project, budget: "30000" })).toBe(false);
    expect(isBudgetInput({ project })).toBe(false);
    expect(
      isRetentionInput({ project, retention: { hotDays: 14, months: 6, archive: true } })
    ).toBe(true);
    expect(isRetentionInput({ project })).toBe(false);
    expect(isRetentionInput({ project, retention: "14" })).toBe(false);
    expect(isRetentionInput({ project, retention: { hotDays: 0 } })).toBe(false);
    expect(isRetentionInput({ project, retention: { maxBytes: 1.5 } })).toBe(false);
    expect(isRetentionInput({ project, retention: { archive: "yes" } })).toBe(false);
  });

  // Catches inputs that name no project, an empty key, a schema that is not an object (a text or a
  // list would be read as one), an issue with no id, and a status a person may not set.
  it("keys, schemas, issues and packets: each names what it acts on", () => {
    expect(isNothing({})).toBe(true);
    expect(isNothing([])).toBe(false);
    expect(isNothing(null)).toBe(false);
    expect(isKeyInput({ project, key: "pk_3f9a" })).toBe(true);
    expect(isKeyInput({ project, key: "" })).toBe(false);
    expect(isKeyInput({ project })).toBe(false);
    expect(isSchemaRegistration({ project, data: { version: "1-0-0" } })).toBe(true);
    expect(isSchemaRegistration({ project, data: [] })).toBe(false);
    expect(isSchemaRegistration({ project, data: "1-0-0" })).toBe(false);
    expect(isSchemaRegistration({ project })).toBe(false);
    expect(isIssueInput({ project, issue: "41" })).toBe(true);
    expect(isIssueInput({ project, issue: "" })).toBe(false);
    expect(isIssueStatusInput({ project, issue: "41", status: "fixed" })).toBe(true);
    expect(isIssueStatusInput({ project, issue: "41", status: "returned" })).toBe(false);
    expect(isIssueStatusInput({ project, issue: "41" })).toBe(false);
    expect(isPacketInput({ project, packet: "p-7f3a" })).toBe(true);
    expect(isPacketInput({ project, packet: "" })).toBe(false);
    expect(isPacketInput({ project })).toBe(false);
  });

  // Catches a text index that reaches the array (`records["2"]` reads record 2 in JavaScript, and
  // the audit row would then hold text), a negative index, a fraction, and an index with no packet.
  it("records.get: a packet and an index that is a whole number from 0, with no upper bound", () => {
    const base = { project, packet: "p-7f3a" };
    expect(isRecordInput({ ...base, index: 0 })).toBe(true);
    expect(isRecordInput({ ...base, index: Number.MAX_SAFE_INTEGER })).toBe(true);
    for (const index of [
      undefined,
      "2",
      2.5,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      null
    ]) {
      expect(isRecordInput({ ...base, index }), String(index)).toBe(false);
    }
    expect(isRecordInput(base)).toBe(false);
    expect(isRecordInput({ project, index: 0 })).toBe(false);
    expect(isRecordInput({ project, packet: "", index: 0 })).toBe(false);
    expect(isRecordInput({ packet: "p-7f3a", index: 0 })).toBe(false);
  });

  // Catches a player id of another length or alphabet (a prefix or a wildcard bound into a lookup)
  // and a cursor of another type or an empty one.
  it("players.get, export and delete need the exact 22-character id", () => {
    expect(isPlayerIdInput({ project, id: player })).toBe(true);
    expect(isPlayerIdInput({ project, id: `${player}x` })).toBe(false);
    expect(isPlayerIdInput({ project, id: player.slice(1) })).toBe(false);
    expect(isPlayerIdInput({ project, id: "Qm3x0c1bq7yJfT2aV9d%zA" })).toBe(false);
    expect(isPlayerIdInput({ project })).toBe(false);
    expect(isPlayerInput({ project, id: player, cursor: "50001" })).toBe(true);
    expect(isPlayerInput({ project, id: player })).toBe(true);
    expect(isPlayerInput({ project, id: player, cursor: "" })).toBe(false);
    expect(isPlayerInput({ project, id: player, cursor: 5 })).toBe(false);
  });

  // Catches a history input that takes the id under another name or of another length, a cursor
  // that is not a row id (a player id pasted there would reach the audit row raw), and a kinds
  // list that is empty, repeated, unknown or not a list.
  it("players.history: the exact 22-character id as player, a cursor of 1 to 16 digits, one to six distinct known kinds", () => {
    const base = { project, player };
    expect(isHistoryInput(base)).toBe(true);
    for (const cursor of ["0", "50001", "1234567890123456"]) {
      expect(isHistoryInput({ ...base, cursor }), cursor).toBe(true);
    }
    expect(
      isHistoryInput({ ...base, kinds: ["error", "economy", "purchase", "session"], cursor: "52" })
    ).toBe(true);
    expect(
      isHistoryInput({
        ...base,
        kinds: ["session", "purchase", "economy", "error", "progress", "game"]
      })
    ).toBe(true);
    for (const kinds of [["purchase"], ["progress"], ["game"]]) {
      expect(isHistoryInput({ ...base, kinds }), JSON.stringify(kinds)).toBe(true);
    }
    for (const cursor of ["abc", "1e3", "-5", "12345678901234567", "", 5, player]) {
      expect(isHistoryInput({ ...base, cursor }), String(cursor)).toBe(false);
    }
    for (const kinds of [
      [],
      ["session", "session"],
      ["log"],
      "session",
      ["Session"],
      ["perf"],
      ["offer"],
      ["game", "game"],
      ["Game"],
      ["session", "purchase", "economy", "error", "progress", "game", "session"]
    ]) {
      expect(isHistoryInput({ ...base, kinds }), JSON.stringify(kinds)).toBe(false);
    }
    expect(isHistoryInput({ project, player: `${player}x` })).toBe(false);
    expect(isHistoryInput({ project, player: player.slice(1) })).toBe(false);
    expect(isHistoryInput({ project })).toBe(false);
    expect(isHistoryInput({ project, id: player })).toBe(false);
    expect(isHistoryInput({ player })).toBe(false);
    expect(isHistoryInput(null)).toBe(false);
  });
});

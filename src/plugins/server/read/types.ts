/**
 * @file Types of the read module: the shapes the read API takes and answers (filters, pages, views,
 * metrics, sessions, quality, issues, records, players, the set inputs) and its `Read*Api` groups
 * with `ReadApi` (spec 02 "API", as changed by spec 04; contract 03 as changed by 07 to 09). What
 * another module folder uses stays in `../types.ts`, which composes `ReadApi` into the public
 * `Api`. Plain types; no runtime code.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { LossReason, PacketRecord, Platform, SchemaData, Severity } from "../../../protocol";
import type {
  Actor,
  BudgetStep,
  Done,
  Filters,
  Page,
  PlayerDeletion,
  PlayerExport,
  PlayersWhy,
  PlayerView,
  ProjectControl,
  ProjectInput,
  ProjectKey,
  ProjectLimits,
  ProjectRetention,
  Range,
  ReadResult,
  StoredPacket,
  Suppressed,
  UniqueAnswer,
  UniqueQuery
} from "../types";

/**
 * How far the detail of the range is written (contract 03 "Detail").
 *
 * @example
 * const detail: Detail = { through: "2026-12-04", folded: [], missing: ["2026-12-02"] };
 */
export type Detail = {
  /** The last day whose detail is written. */
  through: string;
  /** Days whose detail was folded. */
  folded: string[];
  /**
   * Days of the range with a packet whose detail was never written although a later day's was: it
   * will not appear by itself. A day after `through` is not named. For `players.retention` also such
   * days after the range on which a player of its weeks could return: up to 30 days after the Sunday
   * of the last week. `[]` for `dist.*`, whose
   * days not counted are in `folded`.
   */
  missing: string[];
};

/**
 * Today's card of a game on the "All games" screen (contract 09).
 *
 * @example
 * const card: TodayCard = { playersToday: 412, sessionsToday: 1210, crashFreePlayers: 0.98, newIssues: 2, budget: { used: 3120, limit: 20_000, step: "full" }, platforms: { android: 300, ios: 112, web: null } };
 */
export type TodayCard = {
  /** `players.active` of today; `null` under the under-5 rule. */
  playersToday: number | null;
  /** Sessions today. */
  sessionsToday: number;
  /**
   * Share of today's players with no crash, 0 to 1; `null` under the under-5 rule and when crashes
   * are not measured.
   */
  crashFreePlayers: number | null;
  /** Issues first seen today, ignored ones left out. */
  newIssues: number;
  /** Today's budget. */
  budget: { used: number; limit: number; step: BudgetStep };
  /** Players today per platform; `null` under the under-5 rule. */
  platforms: { android: number | null; ios: number | null; web: number | null };
  /** `["crashFreePlayers"]` when crashes are not measured; absent when they are. */
  unmeasured?: string[];
};

/**
 * One game of `projects.list`; `card` is `null` past the invocation's query limit and for a
 * project the plugin's config does not name. A view names its own key `id` (contract 10 §11, D1).
 *
 * @example
 * const entry: ProjectEntry = { id: "mm7k2", name: "memory-missing", status: "active", card };
 */
export type ProjectEntry = {
  /** The project id. */
  id: string;
  /** Slug. */
  name: string;
  /** Active or paused. */
  status: "active" | "paused";
  /** Today's card, or `null`. */
  card: TodayCard | null;
};

/**
 * The collection settings as `projects.get` shows them: the project's own settings and `only`, the
 * record families today's budget step keeps (`null` at every step but `errors-only`; contract 10
 * §11, D2).
 *
 * @example
 * const control: ControlView = { collect: true, sample: 1, only: null, off: [] };
 */
export type ControlView = ProjectControl & {
  /** The only families the step keeps, or `null`. */
  only: string[] | null;
};

/**
 * One project as `projects.get` returns it. `keys` only for admin. A view names its own key `id`
 * (contract 10 §11, D1).
 *
 * @example
 * const view: ProjectView = { id: "mm7k2", name: "memory-missing", status: "active", schemas: ["1-0-0"], budget: { day: "2026-12-05", limit: 20_000, used: 3120, step: "full" }, control, retention, limits, rawDays: 30, apps: ["studio.kitto.memorymissing"] };
 */
export type ProjectView = {
  /** The project id. */
  id: string;
  /** Slug. */
  name: string;
  /** Active or paused. */
  status: "active" | "paused";
  /** Schema versions known. */
  schemas: string[];
  /** Today's budget and the step in force. */
  budget: { day: string; limit: number; used: number; step: BudgetStep };
  /** The collection settings. */
  control: ControlView;
  /** The retention terms. */
  retention: ProjectRetention;
  /** The daily limits. */
  limits: ProjectLimits;
  /** Days of raw packets the game really has. */
  rawDays: number;
  /** The app identifiers a receipt check accepts, the release id first; public in both stores. */
  apps: string[];
  /** The project keys; admin only. */
  keys?: ProjectKey[];
};

/**
 * A value of a metric row: a group key, a number, a hidden number, or `null`. The `sums` of a
 * `game.<name>` row is a field -> sum object, each sum `null` when the row is small (contract
 * 0.6.2). The one boolean is `true` of the reserved key `debug` (delta P1): no group can be named
 * so, the group names are fixed by the metric shapes.
 *
 * @example
 * const value: CellValue = { value: null, suppressed: true };
 */
export type CellValue =
  | string
  | number
  | true
  | null
  | Suppressed
  | Readonly<Record<string, number | null>>;

/**
 * One row of `metrics.query`: `day`, the group keys of `by`, the metric's values, `sessions`,
 * `players` and `playersWhy`. A `dist.*` row asked with a `by` without `"day"` covers the whole
 * range and has no `day`. The keys of each metric are listed in contract 10 §12, generated from
 * `read/roles.ts`.
 *
 * `sessions` is the packets behind the row, at least: a row that sums cells over a key it is not
 * grouped by (`k1` or `k2`) takes, per day, version, platform (and country and install week on the
 * detail table), the largest `sessions` of those cells, then the sum of these, since one packet can
 * be in several of them. The under-5 rule reads that number; `perPlayer` is hidden also when fewer
 * than 5 players are active in its group.
 *
 * A debug row, every cell of it from a version ending in `-dev`, carries every value as a number
 * and `debug: true`; any other row has no `debug` key and keeps the rule. A `progress.cohort` row of
 * one stored value is a debug row when none of its players is real. The windows of `players.active`
 * (`week`, `month`) keep the rule for every row.
 *
 * @example
 * const row: MetricRow = { day: "2026-12-01", currency: "crystals", where: "starBank", count: 412, sum: 10_300, sessions: 380, players: 210, playersWhy: null };
 * const debugRow: MetricRow = { day: "2026-12-08", count: 2, perPlayer: 1, sessions: 2, players: 2, playersWhy: null, debug: true };
 */
export type MetricRow = Record<string, CellValue>;

/**
 * The input of `metrics.query`.
 *
 * @example
 * const query: MetricsQuery = { project: "mm7k2", metric: "economy.spend", range: { from: "2026-12-01", to: "2026-12-05" }, by: ["currency", "where"] };
 */
export type MetricsQuery = ProjectInput & {
  /** A stored metric name. */
  metric: string;
  /** The days. */
  range: Range;
  /** The filters. */
  filters?: Filters;
  /** The group keys. */
  by?: string[];
  /** For `players.active`: players of the day, or of the 7 or 30 days ending on it. */
  window?: "day" | "week" | "month";
};

/**
 * The answer of `metrics.query`.
 *
 * @example
 * const answer: MetricsAnswer = { metric: "economy.spend", estimated: false, detail: { through: "2026-12-04", folded: [], missing: [] }, ignored: [], rows: [] };
 */
export type MetricsAnswer = {
  /** The metric asked for. */
  metric: string;
  /** A day of the range had sampled packets. */
  estimated: boolean;
  /** How far the detail is written. */
  detail: Detail;
  /** Filters the answer could not apply. */
  ignored: string[];
  /** The rows. */
  rows: MetricRow[];
  /**
   * The metric's own name when it is a crash metric (`players.crashed`, `sessions.crashDevice`,
   * `sessions.crashRam`, `sessions.crashScreen`) and crashes are not measured: no rows.
   */
  unmeasured?: string[];
};

/**
 * A group of `sessions.health`.
 *
 * @example
 * const by: HealthBy = "version";
 */
export type HealthBy = "day" | "version" | "device" | "ramGb" | "screen";

/**
 * The input of `sessions.health`.
 *
 * @example
 * const query: HealthQuery = { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" }, by: ["day", "version"] };
 */
export type HealthQuery = ProjectInput & {
  /** The days. */
  range: Range;
  /** The filters; `country` and `installWeek` are not applied and come back in `ignored`. */
  filters?: Filters;
  /** The groups: one, or exactly `["day", "version"]` (contract 10 §11, D10). */
  by: [HealthBy] | ["day", "version"];
};

/**
 * Sessions by how they ended.
 *
 * @example
 * const status: StatusCounts = { ok: 0, exited: 5012, unhandled: 61, crashed: 9, abnormal: 128 };
 */
export type StatusCounts = {
  /** The game closed the app itself. */
  ok: number;
  /** Ended in the background. */
  exited: number;
  /** An error was seen and no end record came. */
  unhandled: number;
  /** The game reported a crash; no client can today. */
  crashed: number;
  /** Ended in the foreground with no end record and no error: the cause is not known, so no crash. */
  abnormal: number;
};

/**
 * One row of `sessions.health`. Which values are present depends on `by` (spec 02, spec 04,
 * contract 10 §11 X7a and §12): rows by `day` or `version` carry `status`, `crashFree`, the means,
 * the percentiles, `crashedPlayers` and `crashFreePlayers`; rows by `device` or `ramGb` carry
 * `status`, `firstScreenMs`, `fps`, `slowShare`, `textureMb` and `crashedPlayers`, and a `device`
 * row also the `ramGb` most of its sessions reported; rows by `screen` carry `status` and
 * `crashedPlayers`. A row of fewer than 5 sessions has its group keys, `sessions` hidden,
 * `players` and `playersWhy` only. Inside a row each value has its own under-5 rule: a mean is left
 * out with fewer than 5 values behind it, a percentile is `null` with fewer than 5 counts, and the
 * player shares are `null` with fewer than 5 active players. A debug row (every cell from a
 * version ending in `-dev`) carries every value and `debug: true`.
 *
 * @example
 * const row: HealthRow = { version: "1.0.3", sessions: 5210, status, crashFree: 0.974, firstScreenMs: 3100, fps: 57.8, players: 1210, playersWhy: null };
 */
export type HealthRow = {
  /** The day, with `by` of `day`. */
  day?: string;
  /** The version, with `by` of `version`. */
  version?: string;
  /** The phone model, with `by` of `device`. */
  device?: string;
  /** Memory in GB as text (`"4"`, `""` unknown), with `by` of `ramGb`; on a `device` row the size most of its sessions reported. */
  ramGb?: string;
  /** The screen, with `by` of `screen`. */
  screen?: string;
  /** Sessions behind the row. */
  sessions: number | Suppressed;
  /** Sessions by status. */
  status?: StatusCounts;
  /**
   * Share of sessions that did not end `crashed`: an `abnormal` end, whose cause is not known, is
   * no crash. Left out when crashes are not measured.
   */
  crashFree?: number;
  /**
   * Mean time to the first screen, ms, over the starts that carry a load time (the
   * `sessions.loadDevice` cells); left out with fewer than 5 of them.
   */
  firstScreenMs?: number;
  /**
   * Mean frames a second over the foreground stretches (one for each `perf.summary`), killed
   * sessions included; left out with fewer than 5 stretches.
   */
  fps?: number;
  /** Share of slow frames, by `device` or `ramGb`; left out with fewer than 5 values. */
  slowShare?: number;
  /** Mean texture memory, MB, by `device` or `ramGb`; left out with fewer than 5 values. */
  textureMb?: number;
  /**
   * Players with a crash; `null` with fewer than 5 active players (by time, device, memory or
   * screen) and when crashes are not measured.
   */
  crashedPlayers?: number | null;
  /**
   * Share of players with no crash, 0 to 1, by `day` or `version`; `null` with fewer than 5 active
   * players and when crashes are not measured.
   */
  crashFreePlayers?: number | null;
  /** Median time to the first screen; `null` for a day not yet counted and with fewer than 5 loads. */
  firstScreenP50?: number | null;
  /** 90th percentile of the time to the first screen; `null` like `firstScreenP50`. */
  firstScreenP90?: number | null;
  /**
   * Median session length, seconds; `null` with fewer than 5 lengths. A session killed in the
   * foreground has no length and is left out; one killed in the background has one when its
   * client is 0.0.6 or later.
   */
  lengthP50?: number | null;
  /** Players behind the row, or `null`. */
  players: number | null;
  /** Why `players` is `null`. */
  playersWhy: PlayersWhy | null;
  /** `true` on a debug row: every cell of it from a version ending in `-dev`; absent otherwise. */
  debug?: true;
};

/**
 * The answer of `sessions.health`.
 *
 * @example
 * const answer: HealthAnswer = { estimated: false, detail: { through: "2026-12-04", folded: [], missing: [] }, ignored: [], rows: [] };
 */
export type HealthAnswer = {
  /** A day of the range had sampled packets. */
  estimated: boolean;
  /** How far the detail is written. */
  detail: Detail;
  /** Filters the answer could not apply. */
  ignored: string[];
  /** The rows. */
  rows: HealthRow[];
  /**
   * The crash values the answer does not give, `status.crashed` among them (its 0 says nothing);
   * absent when crashes are measured.
   */
  unmeasured?: string[];
};

/**
 * The input of a method that takes a project and a range.
 *
 * @example
 * const input: RangeInput = { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } };
 */
export type RangeInput = ProjectInput & {
  /** The days. */
  range: Range;
  /** The cursor of the next page, for paged methods. */
  cursor?: string;
};

/**
 * The input of `quality.summary`: a project and a range, no cursor (contract 10 §11, D22).
 *
 * @example
 * const input: SummaryInput = { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } };
 */
export type SummaryInput = ProjectInput & {
  /** The days. */
  range: Range;
};

/**
 * One reason of `QualitySummary.droppedBy`: what phones lost under it in the range.
 *
 * @example
 * const reason: DroppedReason = { reason: "records.buffer", count: 1200, packets: 140 };
 */
export type DroppedReason = {
  /** One of the ten reasons of contract 01, or `other` for a reason this server does not know. */
  reason: LossReason | "other";
  /** The losses, in the unit of the reason; a count, multiplied by the sample like `dropped.records`. */
  count: number;
  /** Packets that reported the reason, as stored, like `dropped.packets`. */
  packets: number;
};

/**
 * The answer of `quality.summary` (contract 03 "Data quality", contract 07).
 *
 * @example
 * const summary: QualitySummary = { packets: { accepted: 41_200, duplicate: 310, quarantined: 12, counted: 0 }, quarantine: [], dropped: { packets: 180, records: 2240 }, droppedBy: [{ reason: "records.buffer", count: 1200, packets: 140 }, { reason: "packets.refused", count: 6, packets: 6 }], schemas: [], receipts: { valid: 51, duplicate: 2, invalid: 1, unverified: 4 }, clock: { server: 40_100, counter: 900, device: 200 }, retention: { lastRun: "2026-12-05", deletedPackets: 1300 }, approximate: ["duplicate", "quarantined", "counted"], deletes: { pending: 1, overdue: 0, requests: 3, rows: 412, read: 48_100 } };
 */
export type QualitySummary = {
  /** Packets by what the server did with them. */
  packets: { accepted: number; duplicate: number; quarantined: number; counted: number };
  /** Quarantined packets by reason. */
  quarantine: { reason: string; count: number }[];
  /** Packets that reported losses on the phone, and their records. */
  dropped: { packets: number; records: number };
  /**
   * The same losses by reason, from the games that send the split: the reasons with a cell in the
   * range, in the order of contract 01, then `other`. Always present, `[]` when no packet of the
   * range carried the split. For a game that keeps the invariant its counts add up to its
   * `dropped.records`, and older games send no split, so the difference is their losses. The server
   * does not check the split against `dropped`: a reader that subtracts clamps the difference at 0.
   * A packet with two reasons is in the `packets` of both.
   */
  droppedBy: DroppedReason[];
  /** Packets by schema version. */
  schemas: { schema: string; packets: number }[];
  /** Receipt checks by verdict. */
  receipts: { valid: number; duplicate: number; invalid: number; unverified: number };
  /** Sessions by time source at the start. */
  clock: { server: number; counter: number; device: number };
  /** The last retention run, or `null` before the first. */
  retention: { lastRun: string; deletedPackets: number } | null;
  /** The counters that are lower bounds. */
  approximate: ("duplicate" | "quarantined" | "counted")[];
  /**
   * Deletions asked by games (delta spec A5): `pending` not finished, `overdue` those taken 7 or
   * more days ago, and today's `deletes.requests`, `deletes.rows` and `deletes.read`. Not of the
   * range: the state of today. No method lists the ids.
   */
  deletes: { pending: number; overdue: number; requests: number; rows: number; read: number };
};

/**
 * One row of `quality.quarantine`.
 *
 * @example
 * const row: QuarantineRow = { id: 12, day: "2026-12-05", reason: "unknown-name", detail: "shop.open", schema: "1-0-0", version: "1.0.3", build: 31, platform: "android", size: 3100, body: "{\"packet\":…" };
 */
export type QuarantineRow = {
  /** Row id. */
  id: number;
  /** UTC day. */
  day: string;
  /** Why it was quarantined. */
  reason: string;
  /** What exactly. */
  detail: string;
  /** Schema version. */
  schema: string;
  /** App version. */
  version: string;
  /** Build number. */
  build: number;
  /** Platform. */
  platform: string;
  /** Body size in bytes. */
  size: number;
  /** The body, cut to 4 000 characters. */
  body: string;
};

/**
 * The status of an issue. `returned` is set by the server only.
 *
 * @example
 * const status: IssueStatus = "fixed";
 */
export type IssueStatus = "new" | "open" | "fixed" | "ignored" | "returned";

/**
 * The input of `issues.list`.
 *
 * @example
 * const query: IssuesQuery = { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" }, sort: "sessions" };
 */
export type IssuesQuery = RangeInput & {
  /** The filters; each may be a list. */
  filters?: Filters;
  /** Only these statuses; `ignored` issues are left out unless named. */
  status?: IssueStatus[];
  /** The order. */
  sort: "last" | "sessions" | "first";
};

/**
 * One row of `issues.list`. A view names its own key `id` (contract 10 §11, D16).
 *
 * @example
 * const row: IssueRow = { id: "41", type: "TypeError", message: "x is undefined", frame: "board.ts:88", mapped: true, firstDay: "2026-12-01", lastDay: "2026-12-05", firstVersion: "1.0.2", lastVersion: "1.0.3", sessions: 61, players: 40, playersCapped: false, status: "open", screen: "board", days: [{ day: "2026-12-05", count: 12 }] };
 */
export type IssueRow = {
  /** Issue id, the `{issue}` of `issues.get`. */
  id: string;
  /** Error type. */
  type: string;
  /** Message. */
  message: string;
  /** Top frame in our code. */
  frame: string;
  /** Whether a source map grouped it. */
  mapped: boolean;
  /** First day seen. */
  firstDay: string;
  /** Last day seen. */
  lastDay: string;
  /** First version seen. */
  firstVersion: string;
  /** Last version seen. */
  lastVersion: string;
  /** Sessions with it. */
  sessions: number;
  /** Players in the last 13 months, exact up to 1 000. */
  players: number;
  /** `players` reached 1 000 and means "at least". */
  playersCapped: boolean;
  /** The status. */
  status: IssueStatus;
  /**
   * The screen with the most packets of the issue, over the page's range and filters (over the
   * last 90 days ending today in `issues.get`, the same days as its `days`, `phones` and
   * `screens`); a tie goes to the screen seen last, then to the smaller name; an empty screen
   * never wins; `null` when no packet named a screen.
   */
  screen: string | null;
  /** A count per day: inside the page's range in `issues.list`, the last 90 days ending today in `issues.get`. */
  days: { day: string; count: number }[];
};

/**
 * A page of `issues.list`, with `estimated` when a day of the range had sampled packets (contract
 * 10 §11, D14).
 *
 * @example
 * const page: IssuePage = { estimated: false, rows: [], more: false };
 */
export type IssuePage = Page<IssueRow> & {
  /** Sampled players were counted: `players` counts kept players only. */
  estimated: boolean;
};

/**
 * One issue as `issues.get` returns it: the row, the phones, the screens, the source line, and one
 * sample with its trail when the packet is still held. `estimated` when a day the issue was seen
 * on had sampled packets (contract 10 §11, D14).
 *
 * @example
 * const view: IssueView = { ...row, estimated: false, file: "src/board.ts", line: 88, phones: [{ device: "SM-A266B", count: 9 }], screens: [{ screen: "board", count: 12 }] };
 */
export type IssueView = IssueRow & {
  /** Sampled players were counted: `players` counts kept players only. */
  estimated: boolean;
  /** Source file after the map. */
  file?: string;
  /** Source line after the map. */
  line?: number;
  /**
   * Packets by phone model over the last 90 days ending today: the 20 with the most packets, a
   * tie going to the smaller name.
   */
  phones: { device: string; count: number }[];
  /**
   * Packets by screen over the last 90 days ending today: the 20 with the most packets, a tie
   * going to the smaller name. `screen` is taken over the same days, so it is always among them
   * unless it is `null`.
   */
  screens: { screen: string; count: number }[];
  /**
   * One sample: the error record and the records before it in its packet. The record's
   * `a.context` is the game state at the moment of the error as stored (the protocol's
   * `ErrorContext`, trimmed on the phone and re-checked at ingest): it holds no player id and no
   * path to a player. An error from an older build has no `a.context`. `build` and `commit` are
   * those of the sample's packet, read from its stored body (see `RecordRow`); the sample holds no
   * player id.
   */
  sample?: {
    record: PacketRecord;
    trail: PacketRecord[];
    build: number;
    commit: string | null;
  };
};

/**
 * The input of a method that names one issue.
 *
 * @example
 * const input: IssueInput = { project: "mm7k2", issue: "41" };
 */
export type IssueInput = ProjectInput & {
  /** Issue id. */
  issue: string;
};

/**
 * The input of `issues.setStatus`.
 *
 * @example
 * const input: IssueStatusInput = { project: "mm7k2", issue: "41", status: "fixed" };
 */
export type IssueStatusInput = IssueInput & {
  /** The new status. */
  status: "new" | "open" | "fixed" | "ignored";
};

/**
 * The input of `records.search`. `player` is the exact id and is taken in a `POST` body only.
 *
 * @example
 * const query: RecordsQuery = { project: "mm7k2", range: { from: "2026-12-04", to: "2026-12-05" }, sev: "error" };
 */
export type RecordsQuery = RangeInput & {
  /** The filters. */
  filters?: Filters;
  /** Record name. */
  name?: string;
  /** Lowest severity: `warn` or `error` (contract 10 §11, D19). */
  sev?: Extract<Severity, "warn" | "error">;
  /** The part of the game that wrote it. */
  by?: string;
  /** Phone model. */
  device?: string;
  /** The exact player id (admin, dev). */
  player?: string;
};

/**
 * One row of `records.search`. A packet is referenced by its string packet id (contract 10 §11,
 * D17, D18). The row carries the time of its record (delta T4): `at`, worked out on the server
 * from the time the packet was received, how long it waited on the phone (`held`, clients of 0.0.6
 * and later), the record's place in the session (`sentAfter - record.t`) and, for a late
 * `session.end`, how long before the start the killed session was last alive (`ago`). A packet of
 * an older client has no `held`: `at` then leaves the wait out and `atExact` is `false`. `day` is
 * the day the packet was stored, the day a search by range finds it under. It also carries the
 * `build` and the `commit` of its packet, read from the stored body, the place of its record in the
 * stored packet (`index`, so `{ packet, index }` is the address `records.get` reads) and the id of
 * the issue its record was counted in (`issue`).
 *
 * @example
 * const row: RecordRow = { day: "2026-12-05", version: "1.0.3", build: 31, commit: "a1b2c3d", device: "SM-A266B", session: "s-91c2", packet: "p-7f3a", receivedAt: 1_765_000_000_000, sentAfter: 100, held: 7200, at: 1_764_992_740_000, atExact: true, index: 2, issue: "412", record };
 */
export type RecordRow = {
  /** UTC day: the day the packet was stored; `at` is the time of the record. */
  day: string;
  /** App version. */
  version: string;
  /** The packet's build number, `from.build` as stored; `0` when the game set none. */
  build: number;
  /**
   * The short hash of the commit the build was made from, as sent: 7 lowercase hex characters,
   * `-dirty` after them for a build from a changed tree. `null` for a packet that carries none: a
   * client before contract 0.12.0, a dev page. Plain text: the commit may not exist on GitHub.
   */
  commit: string | null;
  /** Phone model. */
  device: string | null;
  /** Session id. */
  session: string;
  /** The packet's own id, the `{packet}` of `records.session`. */
  packet: string;
  /** Server time the packet was received, ms. */
  receivedAt: number;
  /** The packet's `sentAfter`: seconds from the session start to the packing of the packet. */
  sentAfter: number;
  /** The packet's `held`: seconds it waited on the phone before it was sent; `null` when it has none. */
  held: number | null;
  /**
   * Server time of the record, ms:
   * `receivedAt - round((held ?? 0) * 1000) - round((sentAfter - record.t) * 1000)`, and for a
   * late `session.end` with an `ago` above 0 also `- round(ago * 1000)`: the time the killed
   * session was last alive, the time its calendar cell is on.
   */
  at: number;
  /** `true` when the packet has `held`, so `at` counts the wait; `false`: `at` is approximate. */
  atExact: boolean;
  /** The place of the record in the stored packet's `records`, from 0; the `{index}` of `records.get`. */
  index: number;
  /**
   * The id of the issue this record was counted in, as `issues.list` and `issues.get` give it;
   * `null` for a record that is not `error.*`, for an error whose fingerprint has no issue yet
   * (the hourly run links it), and for an entry past the first `limits.errors` of its packet.
   */
  issue: string | null;
  /** The record. */
  record: PacketRecord;
};

/**
 * The input of `records.session`.
 *
 * @example
 * const input: PacketInput = { project: "mm7k2", packet: "p-7f3a" };
 */
export type PacketInput = ProjectInput & {
  /** The packet's own id. */
  packet: string;
};

/**
 * The input of `records.get`: one record by its address, the `packet` and the `index` of a
 * `records.search` or `players.history` row. The address answers while the packet is held.
 *
 * @example
 * const input: RecordInput = { project: "mm7k2", packet: "p-7f3a", index: 2 };
 */
export type RecordInput = PacketInput & {
  /** The place of the record in the stored packet's `records`, from 0: the `index` of a row. */
  index: number;
};

/**
 * The answer of `records.get`: the row of the record, exactly the row `records.search` gives for
 * it, and the records of its packet before it. No player id and no `player` block.
 *
 * @example
 * const view: RecordView = { ...row, index: 2, issue: "412", trail: [sessionStart, progressStart] };
 */
export type RecordView = RecordRow & {
  /** The records of the same packet before this one, in stored order. */
  trail: PacketRecord[];
};

/**
 * The input of `players.get`: one player by the exact id, in a `POST` body; no cursor (contract 10
 * §11, D23).
 *
 * @example
 * const input: PlayerIdInput = { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" };
 */
export type PlayerIdInput = ProjectInput & {
  /** The exact player id. */
  id: string;
};

/**
 * The input of `players.export` and `players.delete`: one player by the exact id, in a `POST`
 * body, and the cursor of the next call.
 *
 * @example
 * const input: PlayerInput = { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA", cursor: "50001" };
 */
export type PlayerInput = PlayerIdInput & {
  /** The cursor of the next call. */
  cursor?: string;
};

/**
 * A kind of record `players.history` returns: the text of the record name before its first `.`.
 * `game` is the schema's free events (`game.<name>`), the other five are framework families.
 *
 * @example
 * const kind: HistoryKind = "progress";
 */
export type HistoryKind = "session" | "purchase" | "economy" | "error" | "progress" | "game";

/**
 * The input of `players.history`: one player by the exact id, in a `POST` body.
 *
 * @example
 * const input: HistoryInput = { project: "mm7k2", player: "Qm3x0c1bq7yJfT2aV9dKzA", kinds: ["purchase", "error"] };
 */
export type HistoryInput = ProjectInput & {
  /** The exact player id: 22 characters of `[A-Za-z0-9_-]`. */
  player: string;
  /** The cursor of the next call: `cursor` of the answer before, as given. */
  cursor?: string;
  /** Only these kinds, one to six distinct; all six when left out. */
  kinds?: HistoryKind[];
};

/**
 * One row of `players.history`: one stored record with the columns of its packet. The keys of a
 * `records.search` row (`RecordRow`, the build, the commit and the time of the record included) and
 * the kind, the platform, the OS version and the device memory of the packet. `index` is the place
 * of the record in the stored packet, not its place in the answer. A `session.start` row
 * and a `session.end` row carry `record.a.state` when the game sent it, as stored. No row holds a
 * player id.
 *
 * @example
 * const row: HistoryRow = { kind: "purchase", day: "2026-12-12", version: "1.0.3", build: 31, commit: "a1b2c3d", platform: "android", os: "14", device: "SM-A266B", ramGb: 4, session: "s-91c2", packet: "p-7f3a", receivedAt: 1_797_076_830_000, sentAfter: 100, held: 30, at: 1_797_076_708_000, atExact: true, index: 1, issue: null, record: { name: "purchase.done", t: 8, sev: "info", by: "app", a: { product: "pack.small" } } };
 */
export type HistoryRow = RecordRow & {
  /** The kind: the text of `record.name` before its first `.`. */
  kind: HistoryKind;
  /** The platform of the packet (`packets.platform`). */
  platform: Platform;
  /** The OS version of the packet (`packets.os`). */
  os: string;
  /** Device memory in GB of the packet (`packets.ram_gb`); `null` where unknown. */
  ramGb: number | null;
};

/**
 * One call of `players.history`.
 *
 * @example
 * const page: HistoryPage = { rows: [], more: false, range: { from: "2026-11-11", to: "2026-12-12" } };
 */
export type HistoryPage = Page<HistoryRow> & {
  /**
   * The first and the last held day of the player; `null` when no day is held. The same on every
   * call. Not `days`: that key of `players.get` and `players.export` is a list of days; not
   * `held`: that key of a row is the seconds its packet waited on the phone.
   */
  range: { from: string; to: string } | null;
};

/**
 * The input of `projects.setControl`.
 *
 * @example
 * const input: ControlInput = { project: "mm7k2", control: { sample: 2 } };
 */
export type ControlInput = ProjectInput & {
  /** The settings to change. */
  control: Partial<ProjectControl>;
};

/**
 * The input of `projects.setBudget`.
 *
 * @example
 * const input: BudgetInput = { project: "mm7k2", budget: 30_000 };
 */
export type BudgetInput = ProjectInput & {
  /** Packets a day. */
  budget: number;
};

/**
 * The input of `projects.setRetention`. `archive: true` is refused in v1.
 *
 * @example
 * const input: RetentionInput = { project: "mm7k2", retention: { hotDays: 14 } };
 */
export type RetentionInput = ProjectInput & {
  /** The terms to change. */
  retention: Partial<ProjectRetention>;
};

/**
 * The input of `projects.retireKey`.
 *
 * @example
 * const input: KeyInput = { project: "mm7k2", key: "pk_3f9a…" };
 */
export type KeyInput = ProjectInput & {
  /** The key to retire. */
  key: string;
};

/**
 * The input of `projects.registerSchema`: the data of `defineSchema`.
 *
 * @example
 * const input: SchemaRegistration = { project: "mm7k2", data: schemaData(schema) };
 */
export type SchemaRegistration = ProjectInput & {
  /** The schema as stored data. */
  data: SchemaData;
};

/**
 * Projects: the "All games" cards, one project, and the settings a person changes without a deploy.
 * Set-methods take effect in other isolates within 60 s.
 *
 * @example
 * ```ts
 * const games = await app.analytics.read.projects.list(env, actor, {}); // { ok: true, value: [ … ] }
 * ```
 */
export type ReadProjectsApi = {
  /**
   * Every project with today's card. All roles. While `config.crashesMeasured` is `false` a card has
   * `crashFreePlayers: null` and `unmeasured: ["crashFreePlayers"]`; with `true` the share is given
   * and the key is absent.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - Nothing.
   * @returns The games, past the query limit with `card: null`.
   * @example
   * ```ts
   * // The console's start screen.
   * const games = await app.analytics.read.projects.list(env, { id: "anna@kitto.studio", role: "read" }, {});
   * games; // { ok: true, value: [{ id: "mm7k2", name: "memory-missing", status: "active", card: { playersToday: 412, … } }] }
   * ```
   */
  list(
    env: WorkerEnv,
    actor: Actor,
    input: Record<string, never>
  ): Promise<ReadResult<ProjectEntry[]>>;
  /**
   * One project. All roles; `apps` for every role, `keys` only for admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project.
   * @returns The project, or `404`.
   * @example
   * ```ts
   * const game = await app.analytics.read.projects.get(env, actor, { project: "mm7k2" });
   * game; // { ok: true, value: { id: "mm7k2", budget: { step: "full", … }, control: { collect: true, sample: 1, only: null, off: [] }, rawDays: 30, apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"], … } }
   * ```
   */
  get(env: WorkerEnv, actor: Actor, input: ProjectInput): Promise<ReadResult<ProjectView>>;
  /**
   * Sets `collect`, `sample` or `off`. Admin, dev. Takes effect with the next ingest answer.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the settings.
   * @returns Done, or `400`, `403`, `404`.
   * @example
   * ```ts
   * // A dev halves the data of a game that runs hot.
   * await app.analytics.read.projects.setControl(env, actor, { project: "mm7k2", control: { sample: 2 } }); // { ok: true, value: { done: true } }
   * ```
   */
  setControl(env: WorkerEnv, actor: Actor, input: ControlInput): Promise<ReadResult<Done>>;
  /**
   * Sets the packets a day. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the budget.
   * @returns Done, or `400`, `403`, `404`.
   * @example
   * ```ts
   * await app.analytics.read.projects.setBudget(env, admin, { project: "mm7k2", budget: 30_000 }); // { ok: true, value: { done: true } }
   * ```
   */
  setBudget(env: WorkerEnv, actor: Actor, input: BudgetInput): Promise<ReadResult<Done>>;
  /**
   * Sets the retention terms. Admin. `archive: true` answers `400` `archive-not-available`.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the terms.
   * @returns Done, or `400`, `403`, `404`.
   * @example
   * ```ts
   * await app.analytics.read.projects.setRetention(env, admin, { project: "mm7k2", retention: { archive: true } });
   * // { ok: false, status: 400, error: "archive-not-available" }
   * ```
   */
  setRetention(env: WorkerEnv, actor: Actor, input: RetentionInput): Promise<ReadResult<Done>>;
  /**
   * Adds a new project key and returns it once; the old one signs until it is retired. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project.
   * @returns The new key, or `403`, `404`.
   * @example
   * ```ts
   * const rotated = await app.analytics.read.projects.rotateKey(env, admin, { project: "mm7k2" });
   * rotated; // { ok: true, value: { key: "pk_…" } }
   * ```
   */
  rotateKey(
    env: WorkerEnv,
    actor: Actor,
    input: ProjectInput
  ): Promise<ReadResult<{ key: string }>>;
  /**
   * Retires a key; the last active key cannot be retired. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the key.
   * @returns Done, or `400`, `403`, `404`.
   * @example
   * ```ts
   * // Every shipped build signs with the new key: the old one goes.
   * await app.analytics.read.projects.retireKey(env, admin, { project: "mm7k2", key: "pk_3f9a…" }); // { ok: true, value: { done: true } }
   * ```
   */
  retireKey(env: WorkerEnv, actor: Actor, input: KeyInput): Promise<ReadResult<Done>>;
  /**
   * Stores one schema version after `schemaFrom` and `schemaProblems`. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the schema data.
   * @returns The version stored, or `400` `schema` with the `problems` of `schemaProblems`, `403`, `404`.
   * @example
   * ```ts
   * await app.analytics.read.projects.registerSchema(env, admin, { project: "mm7k2", data: schemaData(schema) });
   * // { ok: true, value: { schema: "1-0-0" } }
   * ```
   */
  registerSchema(
    env: WorkerEnv,
    actor: Actor,
    input: SchemaRegistration
  ): Promise<ReadResult<{ schema: string }>>;
  /**
   * Runs the scheduled work of one game now, in the request, in the order of `kinds`: `hourly`
   * (the count past the watermark and its resolve), `daily` (yesterday's count from its cursors,
   * then retention when the scheduled one has not run for yesterday), `retention` (past the day's
   * tenth of delete rows, which still counts them) and `forget` (past the day's delete rows and
   * reads, which still count them). Admin. One request holds `subrequests` D1 calls, 20 s and
   * 50 000 rows a statement, so `done: false` says "call again with the same body"; a repeat
   * skips, at the cost of their own check, the kinds already done. Repeated hand runs can use up
   * the day's D1 allowance of the account, which is the admin's choice.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and 1 to 4 distinct kinds.
   * @returns Where the run stopped, or `400`, `403`, `404`.
   * @example
   * ```ts
   * // Close every delete and start the count again, after a bug fix:
   * const kinds: RunKind[] = ["forget", "retention", "daily", "hourly"];
   * let answer = await app.analytics.read.projects.run(env, admin, { project: "mm7k2", kinds });
   * while (answer.ok && !answer.value.done) {
   *   answer = await app.analytics.read.projects.run(env, admin, { project: "mm7k2", kinds });
   * }
   * answer; // { ok: true, value: { done: true, kind: "hourly", calls: 9, rows: 340 } }
   * ```
   */
  run(env: WorkerEnv, actor: Actor, input: RunInput): Promise<ReadResult<RunAnswer>>;
};

/**
 * A kind of scheduled work an admin may start by hand.
 *
 * @example
 * const kind: RunKind = "retention";
 */
export type RunKind = "hourly" | "daily" | "retention" | "forget";

/**
 * The input of `projects.run`.
 *
 * @example
 * const input: RunInput = { project: "mm7k2", kinds: ["forget", "retention"] };
 */
export type RunInput = ProjectInput & {
  /** 1 to 4 distinct kinds, run in this order. */
  kinds: RunKind[];
};

/**
 * The answer of `projects.run`.
 *
 * @example
 * const answer: RunAnswer = { done: false, kind: "retention", calls: 48, rows: 50_012, note: "calls" };
 */
export type RunAnswer = {
  /** Every kind is done; `false`: call again with the same body. */
  done: boolean;
  /** The kind the run stopped in; the last one when `done`. */
  kind: RunKind;
  /** D1 calls the request made, the lookup and the audit row included. */
  calls: number;
  /** Rows the request wrote, deletions included. */
  rows: number;
  /** Why the run stopped before its work was done: the request's calls or its 20 s. */
  note?: "calls" | "time";
};

/**
 * Metrics from the tables the scheduled runs write, never from raw packets.
 *
 * @example
 * ```ts
 * const spend = await app.analytics.read.metrics.query(env, actor, { project: "mm7k2", metric: "economy.spend", range, by: ["currency"] });
 * ```
 */
export type ReadMetricsApi = {
  /**
   * Answers one metric over a range from the metric tables only, grouped by `by`. All roles; every
   * call leaves one audit row. A cell of fewer than 5 sessions is `{ value: null, suppressed: true }`.
   * `players` is a number only for a completed day whose row is exactly one stored players cell
   * (no `country` or `installWeek`, at most one version and one platform, grouped by both keys of
   * the metric or its first alone); else `null` with `playersWhy`. A `part` day's players are
   * multiplied by its scale and the answer is `estimated`. `dist.*` answers `p50`, `p90`, `count`
   * from the days whose distribution is counted; the days left out are in `detail.folded`.
   * While `config.crashesMeasured` is `false` a crash metric (`players.crashed`,
   * `sessions.crashDevice`, `sessions.crashRam`, `sessions.crashScreen`) answers `rows: []` with its
   * name in `unmeasured`; with `true` the key is absent.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The metric, the range, the filters, the groups and, for `players.active`, the window.
   * @returns The rows, or `400` `bad-input`, `403` `forbidden`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The economy screen of the console: spend by currency and place over three days.
   * const spend = await app.analytics.read.metrics.query(env, actor, { project: "mm7k2", metric: "economy.spend", range: { from: "2026-12-03", to: "2026-12-05" }, by: ["currency", "where"] });
   * spend; // { ok: true, value: { metric: "economy.spend", estimated: false, rows: [{ day: "2026-12-04", currency: "gold", where: "shop", count: 8, sum: 80, players: 8, … }], … } }
   * ```
   */
  query(env: WorkerEnv, actor: Actor, input: MetricsQuery): Promise<ReadResult<MetricsAnswer>>;
};

/**
 * Session health: how sessions ended, load time, frame rate and memory.
 *
 * @example
 * ```ts
 * const health = await app.analytics.read.sessions.health(env, actor, { project: "mm7k2", range, by: ["version"] });
 * ```
 */
export type ReadSessionsApi = {
  /**
   * Answers session health by day, version, device, memory or screen, or by day and version, from
   * the metric tables only. All roles; every call leaves one audit row. `crashFree` counts what
   * `isCrash` of the protocol counts; while `config.crashesMeasured` is `false` no row has it, the
   * crash players are `null` and `unmeasured` names them. Percentiles come from the days whose distribution is counted,
   * `null` for a day not yet counted. `country` and `installWeek` are not applied (`ignored`).
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the filters and the groups.
   * @returns The rows, or `400` `bad-input`, `403` `forbidden`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The phones screen: how each model loads and ends its sessions on one day.
   * const health = await app.analytics.read.sessions.health(env, actor, { project: "mm7k2", range: { from: "2026-12-04", to: "2026-12-04" }, by: ["device"] });
   * health; // { ok: true, value: { rows: [{ device: "SM-A266B", ramGb: "4", sessions: 5, firstScreenMs: 3000, fps: 40, crashedPlayers: null, … }], unmeasured: ["crashFree", "crashedPlayers", "crashFreePlayers", "status.crashed"], … } }
   * ```
   */
  health(env: WorkerEnv, actor: Actor, input: HealthQuery): Promise<ReadResult<HealthAnswer>>;
};

/**
 * Data quality: what the server did with the packets, and the quarantine.
 *
 * @example
 * ```ts
 * const quality = await app.analytics.read.quality.summary(env, actor, { project: "mm7k2", range });
 * ```
 */
export type ReadQualityApi = {
  /**
   * Counts of the range: packets, quarantine reasons, losses, schemas, receipts, clocks and the
   * last retention run. All roles. Three counters are lower bounds and the answer says so.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the range; no cursor.
   * @returns The summary, or `400` `bad-input`, `403` `forbidden`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The data-quality screen of the console:
   * const quality = await app.analytics.read.quality.summary(env, actor, { project: "mm7k2", range: { from: "2026-12-03", to: "2026-12-05" } });
   * quality; // { ok: true, value: { packets: { accepted: 13, duplicate: 3, quarantined: 7, counted: 1 }, approximate: ["duplicate", "quarantined", "counted"], … } }
   * ```
   */
  summary(env: WorkerEnv, actor: Actor, input: SummaryInput): Promise<ReadResult<QualitySummary>>;
  /**
   * Quarantine rows of the range, newest first, with a cursor. Admin, dev.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the range and the cursor.
   * @returns A page of rows, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const page = await app.analytics.read.quality.quarantine(env, dev, { project: "mm7k2", range: { from: "2026-12-05", to: "2026-12-05" } });
   * page; // { ok: true, value: { rows: [{ reason: "unknown-name", detail: "shop.open", … }], more: false } }
   * ```
   */
  quarantine(
    env: WorkerEnv,
    actor: Actor,
    input: RangeInput
  ): Promise<ReadResult<Page<QuarantineRow>>>;
};

/**
 * Issues: errors grouped after the source map.
 *
 * @example
 * ```ts
 * const issues = await app.analytics.read.issues.list(env, actor, { project: "mm7k2", range, sort: "sessions" });
 * ```
 */
export type ReadIssuesApi = {
  /**
   * Grouped errors of the range, sorted, with a cursor. All roles. Ignored issues only when the
   * `status` filter names them.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the filters, the statuses, the order and the cursor.
   * @returns A page of issues, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const issues = await app.analytics.read.issues.list(env, actor, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" }, sort: "sessions" });
   * issues; // { ok: true, value: { estimated: false, rows: [{ id: "41", type: "TypeError", sessions: 61, players: 40, playersCapped: false, … }], more: false } }
   * ```
   */
  list(env: WorkerEnv, actor: Actor, input: IssuesQuery): Promise<ReadResult<IssuePage>>;
  /**
   * One issue with its phones, screens, source line and one sample with its trail. All roles.
   * `players` counts the players of the issue's last 13 months up to 1 000; at 1 000
   * `playersCapped` is `true` and the value means "at least". The sample carries no player id; its
   * record carries the error's `a.context` as stored, and the sample carries the `build` and the
   * `commit` of its packet (`commit` is `null` for a packet that has none). The `days`, `phones`, `screens` and `screen`
   * are over the last 90 days ending today (UTC), not the issue's whole life: at most 90 days, 20
   * phones and 20 screens are returned. `screen` is the screen with the most packets over those
   * days (a tie: the one seen last, then the smaller name).
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the issue id (`id` of an `issues.list` row).
   * @returns The issue, or `403`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The console opens one issue from the list: a crash seen by 1 000 players and more.
   * const issue = await app.analytics.read.issues.get(env, actor, { project: "mm7k2", issue: "1" });
   * issue; // { ok: true, value: { id: "1", type: "TypeError", players: 1000, playersCapped: true, screens: [{ screen: "board", count: 1 }], sample: { build: 31, commit: "a1b2c3d", … }, … } }
   * ```
   */
  get(env: WorkerEnv, actor: Actor, input: IssueInput): Promise<ReadResult<IssueView>>;
  /**
   * Sets the status of an issue. Admin, dev. A fixed issue seen again in a newer version becomes
   * `returned` by itself.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the issue and the status.
   * @returns Done, or `400`, `403`, `404`.
   * @example
   * ```ts
   * await app.analytics.read.issues.setStatus(env, dev, { project: "mm7k2", issue: "41", status: "fixed" }); // { ok: true, value: { done: true } }
   * ```
   */
  setStatus(env: WorkerEnv, actor: Actor, input: IssueStatusInput): Promise<ReadResult<Done>>;
};

/**
 * Records and raw packets of the hot term. Admin, dev; every call is audited with the packet ids.
 *
 * @example
 * ```ts
 * const found = await app.analytics.read.records.search(env, dev, { project: "mm7k2", range, sev: "error" });
 * ```
 */
export type ReadRecordsApi = {
  /**
   * Records of level warn and above that match, at most 200 packets a page. Returned packets carry
   * no player id unless the `player` filter named it. Each row carries the record's time `at`,
   * exact (`atExact: true`) when the packet reports how long it waited on the phone, the
   * `build` and the `commit` of its packet (`commit` is `null` for a packet that has none), the
   * `index` of its record in the stored packet and the `issue` its record was counted in (`null`
   * for a record that is not `error.*` and before the hourly run has linked the error).
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the filters and the cursor.
   * @returns A page of records, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const found = await app.analytics.read.records.search(env, dev, { project: "mm7k2", range: { from: "2026-12-04", to: "2026-12-05" }, sev: "error" });
   * found; // { ok: true, value: { rows: [{ day: "2026-12-05", version: "1.0.3", build: 31, commit: "a1b2c3d", held: 7200, at: 1_764_992_740_000, atExact: true, index: 2, issue: "412", record: { name: "error.exception", … }, … }], more: true, cursor: "41230" } }
   * ```
   */
  search(env: WorkerEnv, actor: Actor, input: RecordsQuery): Promise<ReadResult<Page<RecordRow>>>;
  /**
   * One whole stored packet, without the player id, with `receivedAt`, the server time it was
   * received.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the packet's own id (`packet` of a `records.search` row).
   * @returns The packet, or `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const packet = await app.analytics.read.records.session(env, dev, { project: "mm7k2", packet: "p-7f3a" });
   * packet; // { ok: true, value: { packet: "p-7f3a", receivedAt: 1_765_000_000_000, session: { id: "s-91c2", sample: 1 }, records: [ … ], … } }
   * ```
   */
  session(env: WorkerEnv, actor: Actor, input: PacketInput): Promise<ReadResult<StoredPacket>>;
  /**
   * One stored record by its address, the `packet` and the `index` of a `records.search` or
   * `players.history` row: its row (the same keys as a `records.search` row, `issue` included)
   * and `trail`, the records of its packet before it. Admin, dev; no player id in the answer. The
   * address answers while the packet is held (at most the project's hot days); once retention,
   * `players.delete` or the forget sweep has removed the packet, and for an index past the end of
   * the packet, it is `404` `not-found`. Audited with `{ packet, index }`.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the packet's own id and the record's index.
   * @returns The record with its trail, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * // A person opens one error of the list by its address, not the whole packet.
   * const one = await app.analytics.read.records.get(env, dev, { project: "mm7k2", packet: "p-7f3a", index: 2 });
   * one; // { ok: true, value: { packet: "p-7f3a", index: 2, issue: "412", record: { name: "error.exception", … }, trail: [{ name: "session.start", … }, { name: "progress.start", … }], … } }
   * ```
   */
  get(env: WorkerEnv, actor: Actor, input: RecordInput): Promise<ReadResult<RecordView>>;
};

/**
 * Players: unique counts over a range, and one player's data by the exact id a player sent to
 * support. No method lists players.
 *
 * @example
 * ```ts
 * const unique = await app.analytics.read.players.unique(env, actor, { project: "mm7k2", from: "2026-12-01", to: "2026-12-05" });
 * ```
 */
export type ReadPlayersApi = {
  /**
   * Unique players of a range of at most 31 days. All roles. Past the isolate's `uniqueRows` of
   * the day it answers `503` `stale` without reading. Filtered by `crashed` while
   * `config.crashesMeasured` is `false`, it answers no value with `"filter"` and `unmeasured`.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the filters and the group.
   * @returns The players per group, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const payers = await app.analytics.read.players.unique(env, actor, { project: "mm7k2", from: "2026-12-01", to: "2026-12-05", filters: { paid: true } });
   * payers; // { ok: true, value: { estimated: false, rows: [{ players: 51, playersWhy: null }] } }
   * ```
   */
  unique(env: WorkerEnv, actor: Actor, input: UniqueQuery): Promise<ReadResult<UniqueAnswer>>;
  /**
   * One player's row, held days (`days`, the days a packet was stored on) and calendar
   * (`calendar`, the days the player played on, by the server time of the records). While
   * `config.crashesMeasured` is `false`, `crashed` is `false` on every day and `unmeasured` says so.
   * Admin, dev.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the exact id.
   * @returns The player, or `403`, `404`.
   * @example
   * ```ts
   * // Support asks what is held for the id a player mailed in: played on the evening of 12-12,
   * // the packets sent at the next launch.
   * const player = await app.analytics.read.players.get(env, dev, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" });
   * player; // { ok: true, value: { firstDay: "2026-11-02", lastMonth: "2026-12", days: [{ day: "2026-12-13", … }], calendar: [{ day: "2026-12-12", version: "1.0.3", crashed: false, paid: true }, { day: "2026-12-13", … }], unmeasured: ["crashed"], … } }
   * ```
   */
  get(env: WorkerEnv, actor: Actor, input: PlayerIdInput): Promise<ReadResult<PlayerView>>;
  /**
   * A copy of what is still held for one player, 50 000 packet ids a call; `crashed` and
   * `unmeasured` as in `players.get`, on every call. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the exact id and the cursor.
   * @returns One part, or `403`, `404`.
   * @example
   * ```ts
   * const part = await app.analytics.read.players.export(env, admin, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" });
   * part; // { ok: true, value: { player: { … }, days: [ … ], calendar: [{ day: "2026-12-12", version: "1.0.3", crashed: false, paid: true }, …], packets: [ … ], issues: [{ raw: "9f2c41aa…", month: "2026-12" }], more: false, unmeasured: ["crashed"] } }
   * ```
   */
  export(env: WorkerEnv, actor: Actor, input: PlayerInput): Promise<ReadResult<PlayerExport>>;
  /**
   * One player's sessions, purchases, economy events, errors, progress steps and the game's own
   * events over the days still held, newest first: every stored `session.*`, `purchase.*`,
   * `economy.*`, `error.*`, `progress.*` and `game.*` record, `info` level included, each with the
   * columns of its packet (its `build` and `commit` included) and the time of the record. A
   * `session.start` row and a `session.end` row carry `record.a.state` when the game sent it, as
   * stored. `kinds` keeps one to six of those; all six when left out. At most 200 packets and 50 000 packet ids a call. Each call reads up to 50 000
   * packet rows (`playerCallIds`), also when it answers `rows: []` with `more: true`, so a console
   * pages on demand: one call per "load more" with the cursor of the page before, never a loop to
   * the end. Admin. The exact id is named `player` here, as in `records.search`, while
   * `players.get`, `players.export` and `players.delete` name it `id`; a body with `id` is refused
   * with `400`. The answer holds no player id. `range` is the first and the last day held for the
   * player, `null` when none is.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the exact id, the cursor and the kinds.
   * @returns One page, or `400` `bad-input`, `403` `forbidden`, `404` `not-found` (an unknown id, or
   * one whose deletion runs), `503` `stale`.
   * @example
   * ```ts
   * // Support opens a player's page: what she bought and which errors she met, latest first.
   * const input: HistoryInput = { project: "mm7k2", player: "Qm3x0c1bq7yJfT2aV9dKzA", kinds: ["purchase", "error"] };
   * const page = await app.analytics.read.players.history(env, admin, input);
   * page; // { ok: true, value: { range: { from: "2026-11-11", to: "2026-12-12" }, rows: [{ kind: "purchase", day: "2026-12-12", build: 31, commit: "a1b2c3d", session: "s-91c2", at: 1_797_076_800_000, atExact: true, record: { name: "purchase.done", a: { product: "pack.small" }, … }, … }], more: true, cursor: "50001" } }
   * // She presses "load more": one more call, with the cursor of that page.
   * const older = await app.analytics.read.players.history(env, admin, { ...input, cursor: "50001" });
   * ```
   */
  history(env: WorkerEnv, actor: Actor, input: HistoryInput): Promise<ReadResult<HistoryPage>>;
  /**
   * Deletes every row of one player, one batch a call; call again with the cursor while `more`.
   * Aggregated metrics stay. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the exact id and the cursor.
   * @returns What this call deleted, or `403`, `404`.
   * @example
   * ```ts
   * const part = await app.analytics.read.players.delete(env, admin, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" });
   * part; // { ok: true, value: { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false } }
   * ```
   */
  delete(env: WorkerEnv, actor: Actor, input: PlayerInput): Promise<ReadResult<PlayerDeletion>>;
};

/**
 * The read API of the console. Every method checks the role, checks the input by hand, queries,
 * writes an audit row and returns a `ReadResult`; none throws.
 *
 * @example
 * ```ts
 * const result = await app.analytics.read.metrics.query(env, actor, query);
 * if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
 * ```
 */
export type ReadApi = {
  /**
   * The games of the console: the "All games" list with today's card of each, and one game's
   * settings (collection control, budget, retention, keys, schema) with the hand run of its
   * scheduled work. The console's project screens and the `project` CLI call it; most of its
   * methods are admin only.
   *
   * @example
   * ```ts
   * const games = await app.analytics.read.projects.list(env, actor, {}); // { ok: true, value: [ … ] }
   * ```
   */
  projects: ReadProjectsApi;
  /**
   * The numbers behind the console's charts: one metric over a range, from the metric tables
   * only. The console's metric screens, such as the economy screen, call it, every role.
   *
   * @example
   * ```ts
   * const players = await app.analytics.read.metrics.query(env, actor, { project: "mm7k2", metric: "players.active", range: { from: "2026-12-01", to: "2026-12-05" } });
   * ```
   */
  metrics: ReadMetricsApi;
  /**
   * How sessions load, run and end, by day, version, phone model, memory or screen. The
   * phones screen and the health screens of the console call it, every role.
   *
   * @example
   * ```ts
   * const health = await app.analytics.read.sessions.health(env, actor, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" }, by: ["day"] });
   * ```
   */
  sessions: ReadSessionsApi;
  /**
   * What the server did with the packets: the counts of a range and the quarantine rows. The
   * data-quality screen of the console calls it; the quarantine rows are for admin and dev.
   *
   * @example
   * ```ts
   * const quality = await app.analytics.read.quality.summary(env, actor, { project: "mm7k2", range: { from: "2026-12-05", to: "2026-12-05" } });
   * ```
   */
  quality: ReadQualityApi;
  /**
   * The errors of a game grouped into issues: the list, one issue with its sample, and the status a
   * developer sets (fixed, ignored). The issues screens of the console call it.
   *
   * @example
   * ```ts
   * const issue = await app.analytics.read.issues.get(env, actor, { project: "mm7k2", issue: "41" });
   * ```
   */
  issues: ReadIssuesApi;
  /**
   * The raw side of the hot term: a search over warn-and-above records and one whole stored packet.
   * A developer opens it from an issue or the quality screen; every call is audited with the ids.
   *
   * @example
   * ```ts
   * const packet = await app.analytics.read.records.session(env, dev, { project: "mm7k2", packet: "p-7f3a" });
   * ```
   */
  records: ReadRecordsApi;
  /**
   * Unique players over a range for every role, and the support tools for one player by the exact
   * id: the view (admin, dev), the export, the history and the delete (admin). The console's
   * players screen and its support tools call it.
   *
   * @example
   * ```ts
   * const unique = await app.analytics.read.players.unique(env, actor, { project: "mm7k2", from: "2026-12-01", to: "2026-12-07", by: "platform" });
   * ```
   */
  players: ReadPlayersApi;
};

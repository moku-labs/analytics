/**
 * @file Types of the server plugin: `Config`, `State`, `Api`, the context of its modules and the
 * shapes the read API takes and answers (spec 02 "Config", "State", "API", as changed by spec 04;
 * contract 03 as changed by 07 to 09), and the shapes the modules give each other through
 * `api-root.ts`. Plain types; no runtime code.
 */
import type { EnvApi, LogApi } from "@moku-labs/common";
import type { D1, Server, WorkerEnv, WorkerPluginCtx } from "@moku-labs/worker";
import type {
  Packet,
  PacketRecord,
  Platform,
  Schema,
  SchemaData,
  Severity,
  SignedTime,
  Switches
} from "../../protocol";
import type { Spent } from "./bounds";
import type { LookupFrame } from "./lookup";

/**
 * The plugin config: which d1 instances hold the shared database and each game's database.
 * Everything a person changes without a deploy lives in the shared `projects` row instead.
 *
 * @example
 * createApp({ plugins: [d1Plugin, analyticsPlugin], pluginConfigs: { analytics: { shared: "console", projects: { mm7k2: { database: "mm" } } } } });
 */
export type Config = {
  /** Key of the d1 instance that is the shared database. Empty: every method answers `503` `not-configured`. */
  shared: string;
  /** Key of the storage (R2) instance. Empty (the default): no source maps, no archive. */
  bucket: string;
  /** Name of a Workers rate-limit binding (layer 2). Empty (the default): the check is skipped. */
  rateLimit: string;
  /** Project id -> the key of that game's d1 instance. */
  projects: Record<string, { database: string }>;
  /**
   * Subrequests one invocation may make: every scheduled run, the forget sweep and a hand run stop
   * before it. Default 50, the Workers Free plan; a Paid deployment sets its own figure (10 000).
   */
  subrequests: number;
};

/**
 * The budget step in force for a project today (contract 02 "Budget steps").
 *
 * @example
 * const step: BudgetStep = "sample-2"; // between 70 % and 90 % of the day's budget
 */
export type BudgetStep = "full" | "sample-2" | "sample-5" | "errors-only" | "closed";

/**
 * One project key. Keys are not secrets; a retired key no longer signs.
 *
 * @example
 * const key: ProjectKey = { key: "pk_3f9a…", createdAt: "2026-12-05" };
 */
export type ProjectKey = {
  /** The key, signed with as its UTF-8 bytes. */
  key: string;
  /** The UTC day the key was made. */
  createdAt: string;
  /** The UTC day the key was retired; absent while it is active. */
  retiredAt?: string;
};

/**
 * The collection settings a person sets from the console (`projects.control`).
 *
 * @example
 * const control: ProjectControl = { collect: true, sample: 1, off: [] };
 */
export type ProjectControl = {
  /** `false` turns collection off for the whole game. */
  collect: boolean;
  /** Keep one player of N. */
  sample: number;
  /** Families switched off. */
  off: string[];
};

/**
 * The retention terms of a project (spec 02 "Config", decision D12).
 *
 * @example
 * const retention: ProjectRetention = { hotDays: 30, months: 13, archive: false, maxBytes: 400_000_000, auditDays: 365 };
 */
export type ProjectRetention = {
  /** Days raw packets are kept at most. */
  hotDays: number;
  /** Months metrics, issues and players are kept. */
  months: number;
  /** The archive; not available in v1 and treated as `false`. */
  archive: boolean;
  /** Delete the oldest packets above this database size, in bytes. */
  maxBytes: number;
  /** Days audit rows are kept. Required, no default (owner decision O6). */
  auditDays: number;
};

/**
 * The daily limits of a project, stored in its row (spec 02 "Config", spec 04).
 *
 * @example
 * const limits: ProjectLimits = { quarantineRows: 200, metricsRows: 20_000, receipts: 200, uniqueRows: 100_000, funnelRead: 1_000_000, playersRead: 1_000_000, forgetRead: 1_000_000 };
 */
export type ProjectLimits = {
  /** Quarantine rows a day. */
  quarantineRows: number;
  /** Metric rows written a day. */
  metricsRows: number;
  /** Receipt checks a day. */
  receipts: number;
  /** Rows `players.unique` may read a day in one isolate. */
  uniqueRows: number;
  /** Rows the nightly funnel count may read. */
  funnelRead: number;
  /** Rows the nightly players-per-cell count may read (N39). */
  playersRead: number;
  /** Rows the forget steps of a day may read (N45, delta spec A4). */
  forgetRead: number;
};

/**
 * One row of the shared `projects` table (contract 04, as changed by 07).
 *
 * @example
 * const row: ProjectRow = { project: "mm7k2", name: "memory-missing", status: "active", database: "mm", keys, buildKeyHash: "9f2c…", budget: 20_000, control, switches, retention, limits, createdAt: "2026-12-05" };
 */
export type ProjectRow = {
  /** The project id. */
  project: string;
  /** Slug, for example `memory-missing`. */
  name: string;
  /** A paused project answers `404` to the game. */
  status: "active" | "paused";
  /** The key of the game's d1 instance. */
  database: string;
  /** The project keys, newest last. */
  keys: ProjectKey[];
  /** Hash of the secret build key for source maps. */
  buildKeyHash: string;
  /** Packets a day. */
  budget: number;
  /** The collection settings. */
  control: ProjectControl;
  /** The three schema switches. */
  switches: Switches;
  /** The retention terms. */
  retention: ProjectRetention;
  /** The daily limits. */
  limits: ProjectLimits;
  /** The UTC day the project was made. */
  createdAt: string;
};

/**
 * A project row cached in the isolate with its schemas.
 *
 * @example
 * const cached: CachedProject = { row, schemas: new Map([["1-0-0", schema]]), at: 1796472000000 };
 */
export type CachedProject = {
  /** The project row. */
  row: ProjectRow;
  /** Schema version -> schema. */
  schemas: Map<string, Schema>;
  /** When the row was read, ms. */
  at: number;
};

/**
 * One row of the game database's `days` table (contract 04, as changed by 07 and 09).
 *
 * @example
 * const day: DayRow = { day: "2026-12-05", firstId: 41_201, metricsRows: 812, detail: "none", raw: "2026-11-06", estimated: false };
 */
export type DayRow = {
  /** The UTC day. */
  day: string;
  /** The first packet id of the day. */
  firstId: number;
  /** Metric rows written that day. */
  metricsRows: number;
  /** Whether the day's detail was written. */
  detail: "full" | "folded" | "none";
  /** The first day that still has raw packets. */
  raw: string;
  /** A packet of the day had `sample > 1`. */
  estimated: boolean;
  /** The players-per-cell count of the day; absent until the nightly run has tried it. */
  players?: "full" | "part" | "raw-cut" | "allowance";
  /** `B / done` of a `part` day: what the read API multiplies its player values by. */
  playersScale?: number;
  /** The distributions of the day; absent until counted. */
  dist?: "full" | "raw-cut" | "allowance";
  /** The funnel count of the night; absent until counted. */
  funnel?: "full" | "part" | "allowance";
};

/**
 * The plugin state: isolate caches only. An isolate may be dropped at any time, so nothing here
 * is a source of truth.
 *
 * @example
 * const state: State = createState();
 */
export type State = {
  /** Project rows of the shared database, cached per isolate for 60 s. */
  projects: Map<string, CachedProject>;
  /** Configured projects the shared database had no row for, with the time of that read, ms (60 s). */
  misses: Map<string, number>;
  /** Today's budget picture per project, refreshed by every ingest answer. */
  budget: Map<string, { day: string; used: number; step: BudgetStep }>;
  /** The imported time key, once per isolate. */
  timeKey: CryptoKey | undefined;
  /** Quality counters with no packet row, per project and day; they ride on the next accepted packet's batch. */
  pending: Map<string, Record<string, number>>;
  /** Rows `players.unique` read today per project in this isolate (spec 04). */
  uniqueRead: Map<string, { day: string; rows: number }>;
  /** Quarantine rows this isolate wrote today per project, held under `limits.quarantineRows`. */
  quarantine: Map<string, { day: string; rows: number }>;
  /** The warnings already logged once in this isolate (no shared database, no time key, …). */
  warned: Set<string>;
  /** The last `received_at` this isolate gave; each request gets a later one (see `receivedAt`). */
  lastReceived: number;
};

/**
 * The context every module factory takes: the worker plugin context with `require` and `has`,
 * and the `log` and `env` core plugins the worker framework puts on every plugin's context.
 *
 * @example
 * const database = ctx.require(d1Plugin).use(ctx.config.shared);
 */
export type ServerContext = WorkerPluginCtx<Config, State> & {
  /** Reaches a plugin this one depends on, `d1Plugin` above all. */
  require: Server.RequireFn;
  /** Whether an optional plugin (`storage`) is in the app. */
  has: (name: string) => boolean;
  /** The worker app's log; never given a packet body, an address or a player id. */
  log: LogApi;
  /** The worker app's resolved environment, for the secrets (`ANALYTICS_TIME_KEY`). */
  env: EnvApi;
};

/**
 * A role of the console (contract 03).
 *
 * @example
 * const role: Role = "dev";
 */
export type Role = "admin" | "dev" | "read";

/**
 * The person behind a read call, resolved by the console's own guard.
 *
 * @example
 * const actor: Actor = { id: "anna@kitto.studio", role: "admin" };
 */
export type Actor = {
  /** The signed-in email. */
  id: string;
  /** The role. */
  role: Role;
};

/**
 * The actor of an audit row: a role, or `"none"` for a verified sign-in whose email has no role.
 * No read method accepts `"none"`.
 *
 * @example
 * const refused: AuditActor = { id: "guest@example.com", role: "none" };
 */
export type AuditActor = {
  /** The signed-in email. */
  id: string;
  /** The role, or `"none"`. */
  role: Role | "none";
};

/**
 * The answer of a read method: a value, or a refusal with its status. Read methods never throw.
 * The codes (contract 10 §11): `400` `bad-input` (or `range` for a range that is too long, `schema`
 * with the `problems` of a schema `registerSchema` refuses), `403` `forbidden`, `404` `not-found`,
 * `503` `stale` (the database refused the read) or `not-configured`.
 *
 * @example
 * const refused: ReadResult<MetricsAnswer> = { ok: false, status: 403, error: "forbidden" };
 */
export type ReadResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 403 | 404 | 503; error: string; problems?: string[] };

/**
 * What one scheduled run did, per game.
 *
 * @example
 * const report: RunReport = { kind: "hourly", games: [{ project: "mm7k2", packets: 1200, rows: 340, note: "" }], left: 0 };
 */
export type RunReport = {
  /** Which run. */
  kind: "hourly" | "daily" | "forget";
  /**
   * One entry per game the run reached, in the order it took them. `note` is `""`, why the game's
   * work stopped (`"calls"` or `"time"` when the invocation's budget stopped it), or an error.
   */
  games: { project: string; packets: number; rows: number; note: string }[];
  /** The games the run did not reach; they wait for the next run. */
  left: number;
};

/**
 * The filters of a read query (contract 03, as changed by 07 and 09). `country` and
 * `installWeek` filter completed days only.
 *
 * @example
 * const filters: Filters = { version: ["1.0.2", "1.0.3"], platform: "android" };
 */
export type Filters = {
  /** App version, one or a list. */
  version?: string | string[];
  /** Platform, one or a list. */
  platform?: Platform | Platform[];
  /** Region of the phone's settings, one or a list. */
  country?: string | string[];
  /** ISO week of the install, `"YYYY-Www"`. */
  installWeek?: string;
};

/**
 * A range of UTC days, both included.
 *
 * @example
 * const range: Range = { from: "2026-12-01", to: "2026-12-05" };
 */
export type Range = {
  /** First day, `"YYYY-MM-DD"`. */
  from: string;
  /** Last day, `"YYYY-MM-DD"`. */
  to: string;
};

/**
 * How far the detail of the range is written (contract 03 "Detail").
 *
 * @example
 * const detail: Detail = { through: "2026-12-04", folded: [] };
 */
export type Detail = {
  /** The last day whose detail is written. */
  through: string;
  /** Days whose detail was folded. */
  folded: string[];
};

/**
 * A number hidden by the under-5 rule.
 *
 * @example
 * const hidden: Suppressed = { value: null, suppressed: true };
 */
export type Suppressed = { value: null; suppressed: true };

/**
 * Why a player value is `null` (contract 09).
 *
 * @example
 * const why: PlayersWhy = "today";
 */
export type PlayersWhy = "today" | "raw-cut" | "allowance" | "filter" | "few";

/**
 * One page of rows with the cursor of the next one.
 *
 * @example
 * const page: Page<AuditRow> = { rows: [], more: false };
 */
export type Page<T> = {
  /** The rows of this page. */
  rows: T[];
  /** Whether another page follows. */
  more: boolean;
  /** The cursor of the next page, when `more`. */
  cursor?: string;
};

/**
 * The answer of a set-method that has nothing to return.
 *
 * @example
 * const done: Done = { done: true };
 */
export type Done = { done: true };

/**
 * The input of a method that names one project.
 *
 * @example
 * const input: ProjectInput = { project: "mm7k2" };
 */
export type ProjectInput = {
  /** The project id. */
  project: string;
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
  /** Share of today's players with no crash, 0 to 1; `null` under the under-5 rule. */
  crashFreePlayers: number | null;
  /** Issues first seen today, ignored ones left out. */
  newIssues: number;
  /** Today's budget. */
  budget: { used: number; limit: number; step: BudgetStep };
  /** Players today per platform; `null` under the under-5 rule. */
  platforms: { android: number | null; ios: number | null; web: number | null };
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
 * const view: ProjectView = { id: "mm7k2", name: "memory-missing", status: "active", schemas: ["1-0-0"], budget: { day: "2026-12-05", limit: 20_000, used: 3120, step: "full" }, control, retention, limits, rawDays: 30 };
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
  /** The project keys; admin only. */
  keys?: ProjectKey[];
};

/**
 * A value of a metric row: a group key, a number, a hidden number, or `null`. No boolean
 * (contract 10 §11, N14). The `sums` of a `game.<name>` row is a field -> sum object, each sum
 * `null` when the row is small (contract 0.6.2).
 *
 * @example
 * const value: CellValue = { value: null, suppressed: true };
 */
export type CellValue =
  | string
  | number
  | null
  | Suppressed
  | Readonly<Record<string, number | null>>;

/**
 * One row of `metrics.query`: `day`, the group keys of `by`, the metric's values, `sessions`
 * (packets behind the cell), `players` and `playersWhy`. A `dist.*` row asked with a `by` without
 * `"day"` covers the whole range and has no `day`. The keys of each metric are listed in contract
 * 10 §12, generated from `read/roles.ts`.
 *
 * @example
 * const row: MetricRow = { day: "2026-12-01", currency: "crystals", where: "starBank", count: 412, sum: 10_300, sessions: 380, players: 210, playersWhy: null };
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
 * const answer: MetricsAnswer = { metric: "economy.spend", estimated: false, detail: { through: "2026-12-04", folded: [] }, ignored: [], rows: [] };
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
  /** The engine reported a crash. */
  crashed: number;
  /** Ended in the foreground with no end record and no error. */
  abnormal: number;
};

/**
 * One row of `sessions.health`. Which values are present depends on `by` (spec 02, spec 04,
 * contract 10 §11 X7a and §12): rows by `day` or `version` carry `status`, `crashFree`, the means,
 * the percentiles, `crashedPlayers` and `crashFreePlayers`; rows by `device` or `ramGb` carry
 * `status`, `firstScreenMs`, `fps`, `slowShare`, `textureMb` and `crashedPlayers`, and a `device`
 * row also the `ramGb` most of its sessions reported; rows by `screen` carry `status` and
 * `crashedPlayers`. A row of fewer than 5 sessions has its group keys, `sessions` hidden,
 * `players` and `playersWhy` only.
 *
 * @example
 * const row: HealthRow = { version: "1.0.3", sessions: 5210, status, crashFree: 0.974, firstScreenMs: 3100, fps: 57.8, peakMb: 604, players: 1210, playersWhy: null };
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
  /** Share of sessions that ended neither `crashed` nor `abnormal`. */
  crashFree?: number;
  /** Mean time to the first screen, ms. */
  firstScreenMs?: number;
  /** Mean frames a second. */
  fps?: number;
  /** Mean peak memory, MB. */
  peakMb?: number;
  /** Share of slow frames, by `device` or `ramGb`. */
  slowShare?: number;
  /** Mean texture memory, MB, by `device` or `ramGb`. */
  textureMb?: number;
  /** Players with a crash. */
  crashedPlayers?: number | null;
  /** Share of players with no crash, 0 to 1, by `day` or `version`. */
  crashFreePlayers?: number | null;
  /** Median time to the first screen; `null` for a day not yet counted. */
  firstScreenP50?: number | null;
  /** 90th percentile of the time to the first screen. */
  firstScreenP90?: number | null;
  /** Median session length, seconds. */
  lengthP50?: number | null;
  /** Players behind the row, or `null`. */
  players: number | null;
  /** Why `players` is `null`. */
  playersWhy: PlayersWhy | null;
};

/**
 * The answer of `sessions.health`.
 *
 * @example
 * const answer: HealthAnswer = { estimated: false, detail: { through: "2026-12-04", folded: [] }, ignored: [], rows: [] };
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
 * The answer of `quality.summary` (contract 03 "Data quality", contract 07).
 *
 * @example
 * const summary: QualitySummary = { packets: { accepted: 41_200, duplicate: 310, quarantined: 12, counted: 0 }, quarantine: [], dropped: { packets: 180, records: 2240 }, schemas: [], receipts: { valid: 51, duplicate: 2, invalid: 1, unverified: 4 }, clock: { server: 40_100, counter: 900, device: 200 }, retention: { lastRun: "2026-12-05", deletedPackets: 1300 }, approximate: ["duplicate", "quarantined", "counted"], deletes: { pending: 1, overdue: 0, requests: 3, rows: 412, read: 48_100 } };
 */
export type QualitySummary = {
  /** Packets by what the server did with them. */
  packets: { accepted: number; duplicate: number; quarantined: number; counted: number };
  /** Quarantined packets by reason. */
  quarantine: { reason: string; count: number }[];
  /** Packets that reported losses on the phone, and their records. */
  dropped: { packets: number; records: number };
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
 * const row: IssueRow = { id: "41", type: "TypeError", message: "x is undefined", frame: "board.ts:88", mapped: true, firstDay: "2026-12-01", lastDay: "2026-12-05", firstVersion: "1.0.2", lastVersion: "1.0.3", sessions: 61, players: 40, playersCapped: false, status: "open", days: [{ day: "2026-12-05", count: 12 }] };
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
  /** A count per day. */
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
  /** Sessions by phone model. */
  phones: { device: string; count: number }[];
  /** Sessions by screen. */
  screens: { screen: string; count: number }[];
  /** One sample: the error record and the records before it. */
  sample?: { record: PacketRecord; trail: PacketRecord[] };
};

/**
 * The input of a method that names one issue.
 *
 * @example
 * const input: IssueInput = { project: "mm7k2", issue: "i-41" };
 */
export type IssueInput = ProjectInput & {
  /** Issue id. */
  issue: string;
};

/**
 * The input of `issues.setStatus`.
 *
 * @example
 * const input: IssueStatusInput = { project: "mm7k2", issue: "i-41", status: "fixed" };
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
 * D17, D18).
 *
 * @example
 * const row: RecordRow = { day: "2026-12-05", version: "1.0.3", device: "SM-A266B", session: "s-91c2", packet: "p-7f3a", record };
 */
export type RecordRow = {
  /** UTC day. */
  day: string;
  /** App version. */
  version: string;
  /** Phone model. */
  device: string | null;
  /** Session id. */
  session: string;
  /** The packet's own id, the `{packet}` of `records.session`. */
  packet: string;
  /** The record. */
  record: PacketRecord;
};

/**
 * A stored packet as the read API returns it: `player` only when the call named that id.
 *
 * @example
 * const stored: StoredPacket = { packet: "p-7f3a", schema: "1-0-0", sentAfter: 541.2, from, session: { id: "s-91c2", sample: 1 }, records: [], dropped: 0 };
 */
export type StoredPacket = Omit<Packet, "player"> & {
  /** The player block, only when the call named the id. */
  player?: { id: string };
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
 * The input of `players.unique` (spec 04): a range of at most 31 days.
 *
 * @example
 * const query: UniqueQuery = { project: "mm7k2", from: "2026-12-01", to: "2026-12-05", filters: { paid: true }, by: "platform" };
 */
export type UniqueQuery = ProjectInput & {
  /** First day. */
  from: string;
  /** Last day. */
  to: string;
  /** The filters. */
  filters?: {
    version?: string | string[];
    platform?: Platform | Platform[];
    country?: string | string[];
    paid?: true;
    crashed?: true;
  };
  /** One group, or none. */
  by?: "platform" | "country";
};

/**
 * The answer of `players.unique`.
 *
 * @example
 * const answer: UniqueAnswer = { estimated: false, rows: [{ platform: "android", players: 2210, playersWhy: null }] };
 */
export type UniqueAnswer = {
  /** Sampled players were multiplied. */
  estimated: boolean;
  /** One row per group. */
  rows: {
    platform?: Platform;
    country?: string;
    players: number | null;
    playersWhy: "few" | null;
  }[];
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
 * One held day of a player.
 *
 * @example
 * const day: PlayerDay = { day: "2026-12-05", version: "1.0.3", crashed: false, paid: true };
 */
export type PlayerDay = {
  /** UTC day. */
  day: string;
  /** App version that day. */
  version: string;
  /** A crash that day. */
  crashed: boolean;
  /** A purchase that day. */
  paid: boolean;
};

/**
 * The row of one player.
 *
 * @example
 * const player: PlayerRow = { firstDay: "2026-11-02", lastMonth: "2026-12", version: "1.0.3", platform: "android", country: "UA" };
 */
export type PlayerRow = {
  /** First day seen. */
  firstDay: string;
  /** Last month seen, `"YYYY-MM"`. */
  lastMonth: string;
  /** Version at the first packet. */
  version: string;
  /** Platform. */
  platform: Platform;
  /** Region of the phone's settings, or `""`. */
  country: string;
};

/**
 * One player as `players.get` returns it.
 *
 * @example
 * const view: PlayerView = { ...player, days: [{ day: "2026-12-05", version: "1.0.3", crashed: false, paid: true }] };
 */
export type PlayerView = PlayerRow & {
  /** The held days. */
  days: PlayerDay[];
};

/**
 * One issue-player pair of a player: the raw fingerprint and the month it was written.
 *
 * @example
 * const pair: IssuePair = { raw: "9f2c41aa…", month: "2026-12" };
 */
export type IssuePair = {
  /** The raw fingerprint of the error. */
  raw: string;
  /** `YYYY-MM` of the packet that wrote the pair. */
  month: string;
};

/**
 * One call of `players.export`: what is still held, 50 000 packet ids a call. The issue pairs come
 * on the last call only, `[]` before it (delta spec F).
 *
 * @example
 * const part: PlayerExport = { player, days: [], packets: [], issues: [], more: false };
 */
export type PlayerExport = {
  /** The player row. */
  player: PlayerRow;
  /** The held days. */
  days: PlayerDay[];
  /** The held packets of this call. */
  packets: StoredPacket[];
  /** The player's issue pairs, on the last call; `[]` before it. */
  issues: IssuePair[];
  /** Whether another call follows. */
  more: boolean;
  /** The cursor of the next call, when `more`. */
  cursor?: string;
};

/**
 * One call of `players.delete`.
 *
 * @example
 * const part: PlayerDeletion = { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false };
 */
export type PlayerDeletion = {
  /** Rows deleted by this call. */
  deleted: { packets: number; quarantine: number; days: number; player: number };
  /** Whether another call follows. */
  more: boolean;
  /** The cursor of the next call, when `more`. */
  cursor?: string;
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
 * The input of `audit.list`.
 *
 * @example
 * const query: AuditQuery = { range: { from: "2026-12-01", to: "2026-12-05" }, project: "mm7k2" };
 */
export type AuditQuery = {
  /** The days. */
  range: Range;
  /** Only this actor's rows. */
  actor?: string;
  /** Only this project's rows. */
  project?: string;
  /** The cursor of the next page. */
  cursor?: string;
};

/**
 * A JSON value: what survives `JSON.stringify` and `JSON.parse` unchanged.
 *
 * @example
 * const value: JsonValue = { metric: "economy.spend", days: [1, 2], paid: true, note: null };
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * The detail of an audit row: a short JSON object, never a player id.
 *
 * @example
 * const detail: AuditDetail = { metric: "economy.spend", range: { from: "2026-12-01", to: "2026-12-05" } };
 */
export type AuditDetail = { [key: string]: JsonValue };

/**
 * One audit row. A call that named a player holds a hash of the id, never the id.
 *
 * @example
 * const row: AuditRow = { at: 1796472000000, actor: "anna@kitto.studio", role: "admin", method: "metrics.query", project: "mm7k2", detail: { metric: "economy.spend" } };
 */
export type AuditRow = {
  /** When, ms. */
  at: number;
  /** The actor's id. */
  actor: string;
  /** The actor's role. */
  role: Role | "none";
  /** The method, or the console's own `console.…` name. */
  method: string;
  /** The project, or `""`. */
  project: string;
  /** A short detail, the JSON the call recorded. */
  detail: JsonValue;
};

/**
 * A page of the audit log.
 *
 * @example
 * const page: AuditPage = { rows: [], more: false };
 */
export type AuditPage = Page<AuditRow>;

/**
 * The game endpoint of packets.
 *
 * @example
 * ```ts
 * // In the endpoint the console mounts for POST /v1/ingest/{project}:
 * const answer = await app.analytics.ingest.accept(env, exec, request); // 200 { "status": "accepted", … }
 * ```
 */
export type IngestApi = {
  /**
   * Accepts one packet. Refusals come cheapest first (`413`, `404`, `401`, `429`, `400`) and write
   * nothing; a repeat writes nothing. Never throws: a failure from the format check on answers
   * `200` `counted` with `quietHours: 1`. Every answer carries `access-control-allow-origin: *`.
   *
   * @param env - The request's bindings.
   * @param exec - The request's execution context.
   * @param request - The `POST /v1/ingest/{project}?sig=…` request.
   * @returns `200` with an `IngestAnswer`, or a refusal with its code.
   * @example
   * ```ts
   * // A game sent a packet; the console's worker hands it over and returns the answer as is.
   * const answer = await app.analytics.ingest.accept(env, exec, request);
   * answer.status; // 200, body { "status": "accepted", "day": "2026-12-05", "control": …, "time": … }
   * ```
   */
  accept(env: WorkerEnv, exec: ExecutionContext, request: Request): Promise<Response>;
};

/**
 * Deletion asked by a game (delta spec A, contract 0.7.0 "Forget"): the endpoint of the request
 * and the run that sweeps the packets of every pending id.
 *
 * @example
 * ```ts
 * // In the endpoint the console mounts for POST /v1/forget/{project}:
 * const answer = await app.analytics.forget.accept(env, exec, request); // 200 { "taken": true }
 * ```
 */
export type ForgetApi = {
  /**
   * Takes one request to delete a player's data. Refusals come cheapest first (`413` over 256
   * bytes, `404`, `401`, `429` with `{}`, `400`) and write nothing. Past the day's requests (a
   * third of a tenth of the budget, at least 1) it answers `200 { taken: false, quietHours }`; a
   * database error answers the same with `quietHours: 1`. Otherwise `200 { taken: true }`, for a
   * known id and an unknown one alike; the `players` row is gone in the request and the rest goes
   * in a run handed to `exec.waitUntil`. Never throws; no answer holds the id.
   *
   * @param env - The request's bindings.
   * @param exec - The request's execution context; the run goes to its `waitUntil`.
   * @param request - The `POST /v1/forget/{project}?sig=…` request, body `{ "v": 1, "player": … }`.
   * @returns `200` with `{ taken }` (and `quietHours` when not taken), or a refusal with its code.
   * @example
   * ```ts
   * // A player pressed "Delete my data"; the console's worker hands the request over.
   * const answer = await app.analytics.forget.accept(env, exec, request);
   * await answer.json(); // { taken: true }
   * ```
   */
  accept(env: WorkerEnv, exec: ExecutionContext, request: Request): Promise<Response>;
  /**
   * The scheduled sweep: steps of the games from a rotating start, until nothing is left, a day's
   * allowance is used up (`deletes.rows`, `deletes.read`), 20 s have passed or `subrequests` D1
   * calls were made. A game that deleted something gets a `runs` row of kind `forget`. Never throws.
   *
   * @param env - The bindings of the cron invocation.
   * @returns What the run did per game it reached, and `left`, the games it did not reach.
   * @example
   * ```ts
   * // Every 5 minutes, from the cron endpoint the plugin lists:
   * const report = await app.analytics.forget.run(env);
   * report.left; // 0
   * ```
   */
  run(env: WorkerEnv): Promise<RunReport>;
};

/**
 * The game endpoint of the signed server time.
 *
 * @example
 * ```ts
 * // In the endpoint for GET /v1/time/{project}?nonce=…:
 * const answer = await app.analytics.time.answer(env, request); // 200 { "now": …, "nonce": …, "sig": … }
 * ```
 */
export type TimeApi = {
  /**
   * Answers the signed server time for a nonce. Checks the project, the nonce (at most 64
   * base64url characters) and the rate limit; stores nothing. `503` without the time key.
   *
   * @param env - The request's bindings.
   * @param request - The `GET /v1/time/{project}?nonce=…` request.
   * @returns `200` with a `SignedTime`, or `400`, `404`, `429`, `503`.
   * @example
   * ```ts
   * // A game with no packet to send asks for the time once per start.
   * const answer = await app.analytics.time.answer(env, request);
   * answer.status; // 200, body { "now": 1796472000000, "nonce": "p-7f3a", "sig": "MEUCIQ…" }
   * ```
   */
  answer(env: WorkerEnv, request: Request): Promise<Response>;
};

/**
 * The scheduled runs.
 *
 * @example
 * ```ts
 * // The cron endpoint of "17 * * * *":
 * const report = await app.analytics.rollup.hourly(env); // { kind: "hourly", games: [ … ] }
 * ```
 */
export type RollupApi = {
  /**
   * Counts the packets past the watermark into `metrics`, `issue_raw` and `issue_days` and today's
   * player cells, one `batch()` per game, at most 50 000 packets a run, the games from a start that
   * moves by one each hour. Stops before writing when the day's metric rows are used up; a game
   * starts only while 3 of the invocation's `subrequests` and 20 s are left. From 04:00 UTC the
   * calls left finish the night of a game the daily run did not finish, and its retention once.
   * A failed run changes nothing; two runs over the same packets count them once.
   *
   * @param env - The bindings of the cron invocation.
   * @returns What the run did per game it reached, and `left`, the games it did not reach.
   * @example
   * ```ts
   * // Hourly at minute 17, from the cron endpoint the plugin lists:
   * const report = await app.analytics.rollup.hourly(env);
   * report.games[0]; // { project: "mm7k2", packets: 1200, rows: 340, note: "" }
   * report.left; // 0: on the Free plan's 50 calls, at most 10 games are served every hour
   * ```
   */
  hourly(env: WorkerEnv): Promise<RunReport>;
  /**
   * For the UTC day that ended: the detail, the player cells, retention by player, the
   * distributions and the funnel, inside the metric row allowance; `budget_days`; then retention.
   * The games from a start that moves by one each day; a night starts only while the calls of a
   * quiet night are left, and stops before retention would be starved (note `"calls"` or
   * `"time"`). The hourly runs from 04:00 finish what it left.
   *
   * @param env - The bindings of the cron invocation.
   * @returns What the run did per game it reached, and `left`, the games it did not reach.
   * @example
   * ```ts
   * // Daily at 03:23 UTC:
   * const report = await app.analytics.rollup.daily(env);
   * report.games[0]; // { project: "mm7k2", packets: 6, rows: 140, note: "" }: packets retention deleted
   * ```
   */
  daily(env: WorkerEnv): Promise<RunReport>;
};

/**
 * The upload endpoint of compiled source maps.
 *
 * @example
 * ```ts
 * // In the endpoint for PUT /v1/sourcemaps/{project}/{build}/{platform}/{file}:
 * const answer = await app.analytics.sourcemaps.put(env, request); // 200 { "stored": true, "bytes": 123456 }
 * ```
 */
export type SourcemapsApi = {
  /**
   * Stores one compiled lookup file after checking the build key and the size. `503`
   * `no-storage` without a bucket.
   *
   * @param env - The request's bindings.
   * @param request - The `PUT` request with `authorization: Bearer {build key}`.
   * @returns `200` `{ stored, bytes }`, or `401`, `404`, `413`, `503`.
   * @example
   * ```ts
   * // The build machine uploads a map after a release build.
   * const answer = await app.analytics.sourcemaps.put(env, request);
   * answer.status; // 200, body { "stored": true, "bytes": 123456 }
   * ```
   */
  put(env: WorkerEnv, request: Request): Promise<Response>;
};

/**
 * What the server says about a proof (contract 02 "Receipt"). `unverified` is also the answer to a
 * proof whose purchase date is more than 30 days back and to a check past the day's budget.
 *
 * @example
 * const verdict: ReceiptVerdict = "duplicate"; // the store confirms it, the purchase was seen before
 */
export type ReceiptVerdict = "valid" | "duplicate" | "invalid" | "unverified";

/**
 * The body of `POST /v1/receipt/{project}`: the store, the product, and the proof the store handed
 * the game (the signed transaction for Apple, the purchase token for Google). The proof is never
 * stored or logged.
 *
 * @example
 * const body: ReceiptRequest = { store: "apple", product: "crystals.small", proof: "eyJhbGciOiJFUzI1NiIs…" };
 */
export type ReceiptRequest = {
  /** Which store made the proof. */
  store: "apple" | "google";
  /** The product, a name of 1 to 64 characters of `A-Z a-z 0-9 . _ / -`. */
  product: string;
  /** What the store handed the game. */
  proof: string;
};

/**
 * The `200` answer of the receipt endpoint.
 *
 * @example
 * const answer: ReceiptAnswer = { verdict: "valid" };
 */
export type ReceiptAnswer = {
  /** The verdict. */
  verdict: ReceiptVerdict;
};

/**
 * The game endpoint of purchase receipts.
 *
 * @example
 * ```ts
 * // In the endpoint for POST /v1/receipt/{project}:
 * const answer = await app.analytics.receipts.check(env, request); // 200 { "verdict": "valid" }
 * ```
 */
export type ReceiptsApi = {
  /**
   * Checks one purchase with its store and records the verdict by the hash of the purchase id: a
   * new purchase is `valid`, a second check of it `duplicate`. Any failure to check (a store that
   * throws or does not answer in `limits.requestMs`, a database that refuses), the day's
   * `limits.receipts` used up and a purchase date more than 30 days back are `unverified`, and the
   * last two store nothing. The player's analytics switch is not read. Never throws.
   *
   * @param env - The request's bindings.
   * @param request - The `POST /v1/receipt/{project}?sig=…` request.
   * @returns `200` `{ verdict }`, or `400`, `401`, `404`, `413`, `429`, `503`.
   * @example
   * ```ts
   * // The game granted a purchase and asks for the store's verdict.
   * const answer = await app.analytics.receipts.check(env, request);
   * answer.status; // 200, body { "verdict": "duplicate" } on a second check of one purchase
   * ```
   */
  check(env: WorkerEnv, request: Request): Promise<Response>;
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
   * Every project with today's card. All roles.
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
   * One project. All roles; `keys` only for admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project.
   * @returns The project, or `404`.
   * @example
   * ```ts
   * const game = await app.analytics.read.projects.get(env, actor, { project: "mm7k2" });
   * game; // { ok: true, value: { id: "mm7k2", budget: { step: "full", … }, control: { collect: true, sample: 1, only: null, off: [] }, rawDays: 30, … } }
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
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The metric, the range, the filters, the groups and, for `players.active`, the window.
   * @returns The rows, or `400` `bad-input`, `403` `forbidden`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The economy screen of the console, spend by currency and place over five days:
   * const spend = await app.analytics.read.metrics.query(env, actor, {
   *   project: "mm7k2", metric: "economy.spend", range: { from: "2026-12-03", to: "2026-12-05" }, by: ["currency", "where"]
   * });
   * spend; // { ok: true, value: { metric: "economy.spend", estimated: false, detail: { through: "2026-12-04", folded: [] }, ignored: [],
   * //   rows: [{ day: "2026-12-04", currency: "gold", where: "shop", count: 8, sum: 80, sessions: 8, players: 8, playersWhy: null },
   * //          { day: "2026-12-05", currency: "gold", where: "shop", count: { value: null, suppressed: true }, …, players: null, playersWhy: "today" }] } }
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
   * `isCrash` of the protocol counts. Percentiles come from the days whose distribution is counted,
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
   * health; // { ok: true, value: { rows: [{ device: "SM-A266B", ramGb: "4", sessions: 5, status: { ok: 0, exited: 3, unhandled: 0, crashed: 1, abnormal: 1 },
   * //   firstScreenMs: 3000, fps: 40, slowShare: 0.3, textureMb: 400, crashedPlayers: 2, players: null, playersWhy: "filter" }], … } }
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
   * quality; // { ok: true, value: { packets: { accepted: 13, duplicate: 3, quarantined: 7, counted: 1 }, retention: { lastRun: "2026-12-05", deletedPackets: 0 },
   * //   approximate: ["duplicate", "quarantined", "counted"], … } }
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
   * `playersCapped` is `true` and the value means "at least". The sample carries no player id.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the issue id (`id` of an `issues.list` row).
   * @returns The issue, or `403`, `404` `not-found`, `503` `stale`.
   * @example
   * ```ts
   * // The console opens one issue from the list: a crash on the board screen seen by 1 000 players and more.
   * const issue = await app.analytics.read.issues.get(env, actor, { project: "mm7k2", issue: "1" });
   * issue; // { ok: true, value: { id: "1", type: "TypeError", players: 1000, playersCapped: true, estimated: false,
   * //   phones: [{ device: "SM-A266B", count: 1 }], screens: [{ screen: "board", count: 1 }], sample: { record: { name: "error.exception", … }, trail: [ … ] }, … } }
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
   * await app.analytics.read.issues.setStatus(env, dev, { project: "mm7k2", issue: "i-41", status: "fixed" }); // { ok: true, value: { done: true } }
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
   * no player id unless the `player` filter named it.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the filters and the cursor.
   * @returns A page of records, or `400`, `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const found = await app.analytics.read.records.search(env, dev, { project: "mm7k2", range: { from: "2026-12-04", to: "2026-12-05" }, sev: "error" });
   * found; // { ok: true, value: { rows: [{ day: "2026-12-05", version: "1.0.3", record: { name: "error.uncaught", … }, … }], more: true, cursor: "41230" } }
   * ```
   */
  search(env: WorkerEnv, actor: Actor, input: RecordsQuery): Promise<ReadResult<Page<RecordRow>>>;
  /**
   * One whole stored packet, without the player id.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the packet's own id (`packet` of a `records.search` row).
   * @returns The packet, or `403`, `404`, `503` `stale`.
   * @example
   * ```ts
   * const packet = await app.analytics.read.records.session(env, dev, { project: "mm7k2", packet: "p-7f3a" });
   * packet; // { ok: true, value: { packet: "p-7f3a", session: { id: "s-91c2", sample: 1 }, records: [ … ], … } }
   * ```
   */
  session(env: WorkerEnv, actor: Actor, input: PacketInput): Promise<ReadResult<StoredPacket>>;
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
   * the day it answers `503` `stale` without reading.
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
   * One player's row and held days. Admin, dev.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project and the exact id.
   * @returns The player, or `403`, `404`.
   * @example
   * ```ts
   * // Support asks what is held for the id a player mailed in.
   * const player = await app.analytics.read.players.get(env, dev, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" });
   * player; // { ok: true, value: { firstDay: "2026-11-02", lastMonth: "2026-12", days: [ … ], … } }
   * ```
   */
  get(env: WorkerEnv, actor: Actor, input: PlayerIdInput): Promise<ReadResult<PlayerView>>;
  /**
   * A copy of what is still held for one player, 50 000 packet ids a call. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The project, the exact id and the cursor.
   * @returns One part, or `403`, `404`.
   * @example
   * ```ts
   * const part = await app.analytics.read.players.export(env, admin, { project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" });
   * part; // { ok: true, value: { player: { … }, days: [ … ], packets: [ … ], issues: [{ raw: "9f2c41aa…", month: "2026-12" }], more: false } }
   * ```
   */
  export(env: WorkerEnv, actor: Actor, input: PlayerInput): Promise<ReadResult<PlayerExport>>;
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
   * Projects and their settings.
   *
   * @example
   * ```ts
   * const games = await app.analytics.read.projects.list(env, actor, {}); // { ok: true, value: [ … ] }
   * ```
   */
  projects: ReadProjectsApi;
  /**
   * Metrics.
   *
   * @example
   * ```ts
   * const players = await app.analytics.read.metrics.query(env, actor, { project: "mm7k2", metric: "players.active", range: { from: "2026-12-01", to: "2026-12-05" } });
   * ```
   */
  metrics: ReadMetricsApi;
  /**
   * Session health.
   *
   * @example
   * ```ts
   * const health = await app.analytics.read.sessions.health(env, actor, { project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" }, by: ["day"] });
   * ```
   */
  sessions: ReadSessionsApi;
  /**
   * Data quality.
   *
   * @example
   * ```ts
   * const quality = await app.analytics.read.quality.summary(env, actor, { project: "mm7k2", range: { from: "2026-12-05", to: "2026-12-05" } });
   * ```
   */
  quality: ReadQualityApi;
  /**
   * Issues.
   *
   * @example
   * ```ts
   * const issue = await app.analytics.read.issues.get(env, actor, { project: "mm7k2", issue: "i-41" });
   * ```
   */
  issues: ReadIssuesApi;
  /**
   * Records and raw packets.
   *
   * @example
   * ```ts
   * const packet = await app.analytics.read.records.session(env, dev, { project: "mm7k2", packet: "p-7f3a" });
   * ```
   */
  records: ReadRecordsApi;
  /**
   * Players.
   *
   * @example
   * ```ts
   * const unique = await app.analytics.read.players.unique(env, actor, { project: "mm7k2", from: "2026-12-01", to: "2026-12-07", by: "platform" });
   * ```
   */
  players: ReadPlayersApi;
};

/**
 * The audit log in the shared database.
 *
 * @example
 * ```ts
 * await app.analytics.audit.record(env, { id: "anna@kitto.studio", role: "admin" }, "console.role.set", "", { who: "max@kitto.studio", role: "dev" });
 * ```
 */
export type AuditApi = {
  /**
   * Writes one audit row and never throws: a failed write is logged and the caller goes on.
   *
   * @param env - The request's bindings.
   * @param actor - The person, with role `"none"` for a verified sign-in that has no role.
   * @param method - The method, or the console's own name with a `console.` prefix.
   * @param project - The project, or `""`.
   * @param detail - A short detail, JSON-serialisable; never a player id.
   * @returns Resolves once the row is written or the failure is logged.
   * @example
   * ```ts
   * // The console refuses a sign-in whose email has no role, and records it.
   * await app.analytics.audit.record(env, { id: "guest@example.com", role: "none" }, "console.signin.refused", "", {});
   * ```
   */
  record(
    env: WorkerEnv,
    actor: AuditActor,
    method: string,
    project: string,
    detail: AuditDetail
  ): Promise<void>;
  /**
   * Audit rows of the range, newest first, with a cursor. Admin.
   *
   * @param env - The request's bindings.
   * @param actor - The signed-in person.
   * @param input - The range, the actor, the project and the cursor.
   * @returns A page of rows, or `400`, `403`, `503` `stale`.
   * @example
   * ```ts
   * const page = await app.analytics.audit.list(env, admin, { range: { from: "2026-12-01", to: "2026-12-05" }, project: "mm7k2" });
   * page; // { ok: true, value: { rows: [{ actor: "anna@kitto.studio", method: "metrics.query", … }], more: false } }
   * ```
   */
  list(env: WorkerEnv, actor: Actor, input: AuditQuery): Promise<ReadResult<AuditPage>>;
};

/**
 * The API of the server plugin, reached as `app.analytics` in the console's worker app and as
 * `ctx.require(analyticsPlugin)` inside an endpoint.
 *
 * @example
 * ```ts
 * endpoint("/v1/time/{project}").get(({ env, request, require }) => require(analyticsPlugin).time.answer(env, request));
 * ```
 */
export type Api = {
  /**
   * Packets from games.
   *
   * @example
   * ```ts
   * endpoint("/v1/ingest/{project}").post(({ env, exec, request, require }) => require(analyticsPlugin).ingest.accept(env, exec, request));
   * ```
   */
  ingest: IngestApi;
  /**
   * Deletion asked by a game: the request and the sweep.
   *
   * @example
   * ```ts
   * endpoint("/v1/forget/{project}").post(({ env, exec, request, require }) => require(analyticsPlugin).forget.accept(env, exec, request));
   * ```
   */
  forget: ForgetApi;
  /**
   * The signed server time.
   *
   * @example
   * ```ts
   * endpoint("/v1/time/{project}").get(({ env, request, require }) => require(analyticsPlugin).time.answer(env, request));
   * ```
   */
  time: TimeApi;
  /**
   * The scheduled runs.
   *
   * @example
   * ```ts
   * endpoint("17 * * * *").all(async ({ env, require }) => Response.json(await require(analyticsPlugin).rollup.hourly(env)));
   * ```
   */
  rollup: RollupApi;
  /**
   * Source-map upload.
   *
   * @example
   * ```ts
   * endpoint("/v1/sourcemaps/{project}/{build}/{platform}/{file}").put(({ env, request, require }) => require(analyticsPlugin).sourcemaps.put(env, request));
   * ```
   */
  sourcemaps: SourcemapsApi;
  /**
   * Purchase receipts.
   *
   * @example
   * ```ts
   * endpoint("/v1/receipt/{project}").post(({ env, request, require }) => require(analyticsPlugin).receipts.check(env, request));
   * ```
   */
  receipts: ReceiptsApi;
  /**
   * The read API of the console.
   *
   * @example
   * ```ts
   * const spend = await app.analytics.read.metrics.query(env, actor, { project: "mm7k2", metric: "economy.spend", range: { from: "2026-12-01", to: "2026-12-05" } });
   * ```
   */
  read: ReadApi;
  /**
   * The audit log.
   *
   * @example
   * ```ts
   * await app.analytics.audit.record(env, admin, "console.role.set", "", { who: "max@kitto.studio", role: "dev" });
   * ```
   */
  audit: AuditApi;
};

/**
 * What the projects module gives the other modules.
 *
 * @example
 * const game = await projects.lookup(env, "mm7k2");
 */
export type ProjectsModule = {
  /**
   * The cached row of a configured project and its schemas; one `batch()` on the shared database
   * on a miss. An id that is not a key of `config.projects` is unknown at once, with no database
   * and no cache entry.
   */
  lookup(env: WorkerEnv, project: string): Promise<CachedProject | undefined>;
  /** The cached row of a project, or `undefined`; never reads a database. */
  cached(project: string): CachedProject | undefined;
  /**
   * Whether `lookup` answers without a D1 call: a cached row, or a miss remembered for 60 s (a
   * project created by the CLI is seen at most 60 s later). What the call budgets of the runs use.
   */
  known(project: string): boolean;
  /** Forgets the cached row and the remembered miss of a project: after an admin write. */
  drop(project: string): void;
  /** Whether a project id is a key of `config.projects`. */
  configured(project: string): boolean;
  /** The game's d1 instance, by `config.projects[project].database`. */
  db(project: string): D1.D1DatabaseApi;
  /** The shared database, by `config.shared`. */
  shared(): D1.D1DatabaseApi;
};

/**
 * What the time module gives: the public `answer`, and `signed` for the ingest answer.
 *
 * @example
 * const time = await timeModule.signed("mm7k2", "p-7f3a");
 */
export type TimeModule = TimeApi & {
  /** The signed time for a nonce, or `undefined` without a usable secret (logged once). */
  signed(project: string, nonce: string): Promise<SignedTime | undefined>;
};

/**
 * A frame after the map.
 *
 * @example
 * const frame: SourceFrame = { file: "src/board.ts", line: 88, name: "flip" };
 */
export type SourceFrame = LookupFrame;

/**
 * One raw frame to resolve: the build and platform whose map applies, and the stack line.
 *
 * @example
 * const ask: FrameAsk = { build: 31, platform: "android", raw: "    at flip (https://g.test/game.js:1:200)" };
 */
export type FrameAsk = {
  /** Build number, `from.build`. */
  build: number;
  /** Platform. */
  platform: string;
  /** The stack line as stored. */
  raw: string;
};

/**
 * What a resolution gives: the frame of each ask (`undefined` when no map covers it), keyed by
 * `frameKey`, and the rows for the `frames` cache of the frames read from the bucket this time.
 *
 * @example
 * const { frames, fresh } = await sourcemaps.resolveFrames(env, "mm7k2", asks);
 */
export type Resolution = {
  /** `frameKey(ask)` -> the frame, or `undefined`. */
  frames: Map<string, SourceFrame | undefined>;
  /** Frames read from the bucket, for `cacheStatements`. */
  fresh: { ask: FrameAsk; frame: SourceFrame | undefined }[];
};

/**
 * What the sourcemaps module gives: the public `put`, and the resolution for the issues module.
 *
 * @example
 * const { frames } = await sourcemaps.resolveFrames(env, "mm7k2", [{ build: 31, platform: "android", raw }]);
 */
export type SourcemapsModule = SourcemapsApi & {
  /**
   * Resolves raw frames: one read of the `frames` cache and the `source_maps` rows for all of
   * them, then two ranged reads of the bucket for each frame that is not cached and has a map.
   * Without a bucket nothing is read and every frame is `undefined`.
   */
  resolveFrames(env: WorkerEnv, project: string, asks: readonly FrameAsk[]): Promise<Resolution>;
};

/**
 * The packet ids one hourly batch takes: `after < id <= through`.
 *
 * @example
 * const window: PacketWindow = { after: 41_200, through: 42_400 };
 */
export type PacketWindow = {
  /** The watermark before the run. */
  after: number;
  /** The last id the run took. */
  through: number;
};

/**
 * What one resolution run did for one game.
 *
 * @example
 * const done: IssuesRun = { resolved: 4, rows: 17 };
 */
export type IssuesRun = {
  /** Raw fingerprints attached to an issue. */
  resolved: number;
  /** Rows the run wrote. */
  rows: number;
};

/**
 * What the issues module gives the hourly run.
 *
 * @example
 * const done = await issues.resolve(env, "mm7k2", 7, { after: 41_200, through: 42_400 });
 */
export type IssuesModule = {
  /**
   * Attaches at most `limit` raw fingerprints of one game that have no issue yet, the oldest
   * first. `window` is the hourly batch just written: its packets of the attached raw
   * fingerprints get their `issue_days` now.
   */
  resolve(env: WorkerEnv, project: string, limit: number, window: PacketWindow): Promise<IssuesRun>;
};

/**
 * What one retention run did for one game.
 *
 * @example
 * const report: RetentionReport = { cut: 12_000, deleted: 1300, left: 0, rows: 1340, more: false };
 */
export type RetentionReport = {
  /** Packets below this id are past the cut. */
  cut: number;
  /** Packets deleted this run. */
  deleted: number;
  /** Packet ids past the cut still to delete on the following nights. */
  left: number;
  /** Rows the run wrote, deletions included. */
  rows: number;
  /**
   * Work is left: the cut left packets, a delete with a bound above 0 deleted exactly its bound, or
   * the batch of the terms failed. Only a hand run acts on it.
   */
  more: boolean;
};

/**
 * How a run started by an admin differs from the scheduled one.
 *
 * @example
 * const options: RunOptions = { byHand: true };
 */
export type RunOptions = {
  /** Past the day's shares of delete rows and reads; what it does is still counted in them. */
  byHand: boolean;
};

/**
 * What the retention module gives `rollup.daily`, the hourly run and `projects.run`.
 *
 * @example
 * const report = await retention.run(env, "mm7k2", Date.now());
 */
export type RetentionModule = {
  /** Runs retention for one game; by hand, the player deletes are past the day's tenth. */
  run(env: WorkerEnv, project: string, now: number, options?: RunOptions): Promise<RetentionReport>;
};

/**
 * What one game's part of a hand run did.
 *
 * @example
 * const one: OneRun = { done: false, rows: 340, note: "calls" };
 */
export type OneRun = {
  /** The part's work is done. */
  done: boolean;
  /** Rows it wrote. */
  rows: number;
  /** `""`, or why it stopped: `"calls"`, `"time"`, or an error. */
  note: string;
};

/**
 * The one-game runs `projects.run` starts, built by the plugin root from the rollup, retention and
 * forget modules (the read module imports none of them). Each counts its D1 calls into `spent`.
 *
 * @example
 * const hourly = await runs.hourlyOne(env, "mm7k2", spent);
 */
export type RunsModule = {
  /** The hourly count of one game and its resolve. Done when the window reached the top packet. */
  hourlyOne(env: WorkerEnv, project: string, spent: Spent): Promise<OneRun>;
  /**
   * Yesterday's count of one game from its cursors, then its retention when the `retention` marker
   * is older than yesterday. Done when both markers are at yesterday.
   */
  nightOne(env: WorkerEnv, project: string, spent: Spent): Promise<OneRun>;
  /** `retention.run` (give it the counted bindings). */
  retention(
    env: WorkerEnv,
    project: string,
    now: number,
    options?: RunOptions
  ): Promise<RetentionReport>;
  /** The forget sweep of one game under `spent`; done when a step answered idle. */
  forget(env: WorkerEnv, project: string, spent: Spent, options?: RunOptions): Promise<OneRun>;
};

/**
 * What the players module gives the read API: the unique players of a range and the three reads
 * of one player by the exact id, each over the game database of the call.
 *
 * @example
 * const view = await players.get(scope.database, "Qm3x0c1bq7yJfT2aV9dKzA");
 */
export type PlayersModule = {
  /** Whether a range of days is longer than a `players.unique` range may be, both days counted. */
  isTooLong(from: string, to: string): boolean;
  /** The `player_days` rows a `players.unique` of the range will read. */
  uniqueRows(database: D1Database, query: UniqueQuery): Promise<number>;
  /** `players.unique` from `player_days` at query time. */
  unique(database: D1Database, query: UniqueQuery): Promise<UniqueAnswer>;
  /** `players.get`: the row and the held days, or `undefined`. */
  get(database: D1Database, id: string): Promise<PlayerView | undefined>;
  /** `players.export`: one call of what is held of a player. */
  export(
    database: D1Database,
    id: string,
    cursor?: string
  ): Promise<PlayerExport | "bad-cursor" | undefined>;
  /** `players.delete`: one batch a call over the same id ranges as `export`. */
  delete(
    database: D1Database,
    id: string,
    today: string,
    cursor?: string,
    hotDays?: number
  ): Promise<PlayerDeletion | "bad-cursor" | undefined>;
};

/**
 * What the player statements of one accepted packet need.
 *
 * @example
 * const facts: PlayerFacts = { packet: "p-7f3a", player: "Qm3x0c1bq7yJfT2aV9dKzA", receivedAt: 1796472000000, day: "2026-12-05", week: "2026-W49", month: "2026-12", version: "1.0.3", platform: "android", country: "UA", sample: 1, crashed: false, paid: true };
 */
export type PlayerFacts = {
  /** The packet id, for the gate. */
  packet: string;
  /** The player id. */
  player: string;
  /** The request's `received_at`, ms, for the gate. */
  receivedAt: number;
  /** Server UTC day. */
  day: string;
  /** ISO week of the server day. */
  week: string;
  /** `"YYYY-MM"` of the server day. */
  month: string;
  /** App version. */
  version: string;
  /** Platform. */
  platform: string;
  /** `from.region`. */
  country: string;
  /** `session.sample`. */
  sample: number;
  /** `flags.crashed` of the check. */
  crashed: boolean;
  /** `flags.paid` of the check. */
  paid: boolean;
};

/**
 * The metric rows each part of a nightly run would write at most, estimated from one read.
 *
 * @example
 * const needs: RunNeeds = { hourly: 4000, folded: 3000, detail: 9000, dist: 700, players: 30_000, funnel: 120 };
 */
export type RunNeeds = {
  /** Rows kept back for the rest of today's hourly runs and the day's own cells. */
  hourly: number;
  /** The day's detail folded (country and install week `''`). */
  folded: number;
  /** The day's detail whole. */
  detail: number;
  /** The `dist.*` cells of the day. */
  dist: number;
  /** The `metric_players` rows of the day, all chunks. */
  players: number;
  /** The `funnel_players` rows, the scratch rows included. */
  funnel: number;
};

/**
 * What a nightly run does within its allowance.
 *
 * @example
 * const plan: RunPlan = { detail: "full", dist: true, players: false, funnel: false };
 */
export type RunPlan = {
  /** Write the detail whole, folded, or not at all. */
  detail: "full" | "folded" | "none";
  /** Count the distributions. */
  dist: boolean;
  /** Count the player cells. */
  players: boolean;
  /** Count the funnel; it goes with the player cells. */
  funnel: boolean;
};

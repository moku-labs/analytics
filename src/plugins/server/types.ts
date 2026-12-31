/**
 * @file Types of the server plugin: `Config`, `State`, `Api`, the context of its modules, the
 * shapes of the audit log and of what the players module gives, and the shapes the modules give
 * each other through `api-root.ts` (spec 02 "Config", "State", "API", as changed by spec 04;
 * contract 03 as changed by 07 to 09). The shapes the read API takes and answers, and its `Read*Api`
 * groups, are in `read/types.ts`. Plain types; no runtime code.
 */
import type { EnvApi, LogApi } from "@moku-labs/common";
import type { D1, Server, WorkerEnv, WorkerPluginCtx } from "@moku-labs/worker";
import type { Packet, Platform, Schema, SignedTime, Switches } from "../../protocol";
import type { Spent } from "./bounds";
import type { LookupFrame } from "./lookup";
import type { ReadApi } from "./read/types";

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
  /**
   * Whether a game of this deployment can report a session that ended `crashed`. Default `false`,
   * since no client can today: the read API then gives no crash number and names the ones it leaves
   * out in `unmeasured`. A deployment turns it on when its games' native shell reports crashes.
   */
  crashesMeasured: boolean;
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
 * const row: ProjectRow = { project: "mm7k2", name: "memory-missing", status: "active", database: "mm", keys, buildKeyHash: "9f2c…", budget: 20_000, control, switches, retention, limits, createdAt: "2026-12-05", apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"] };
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
  /**
   * The app identifiers a receipt check accepts (Apple's bundle id, Google's package name), the
   * release id first; at most 4. Empty: no receipt can be checked, every one is `unverified`.
   */
  apps: string[];
};

/**
 * The Google access token of an isolate with the key that signed for it.
 *
 * @example
 * const google: GoogleToken = { key, email: "analytics@kitto.iam.gserviceaccount.com", token: "ya29.…", until: 1796475540000 };
 */
export type GoogleToken = {
  /** The service account's private key, imported once. */
  key: CryptoKey;
  /** The service account's `client_email` the key belongs to. */
  email: string;
  /** The access token. */
  token: string;
  /** Until when the token is used, ms: 60 s before Google says it expires. */
  until: number;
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
  /** The Google access token and its key, once a Google check got one; never logged or stored. */
  google: GoogleToken | undefined;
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
  /**
   * Country of the request's IP address, from Cloudflare (`cf.country`), or `""`. Rows stored
   * before 2026-12-08 hold the phone's language region. One or a list.
   */
  country?: string | string[];
  /** ISO week of the install, `"YYYY-Www"`. */
  installWeek?: string;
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
 * A stored packet as the read API returns it (`records.session`, the packets of `players.export`):
 * the packet's body as stored, `player` only when the call named that id, and `receivedAt`, the
 * server time the packet was received. A packet of a client of 0.0.6 or later also carries `held`
 * in its body: the seconds it waited on the phone before it was sent. A packet of a game that sends
 * the split of its losses carries `droppedBy` after `dropped`, as `checkPacket` cleaned it: the
 * known reasons and `other`, never a name from the phone; a packet stored before the server read
 * the split has none.
 *
 * @example
 * const stored: StoredPacket = { packet: "p-7f3a", schema: "1-0-0", sentAfter: 541.2, from, session: { id: "s-91c2", sample: 1 }, records: [], dropped: 0, receivedAt: 1_765_000_000_000 };
 */
export type StoredPacket = Omit<Packet, "player"> & {
  /** The player block, only when the call named the id. */
  player?: { id: string };
  /** Server time the packet was received, ms. */
  receivedAt: number;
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
  /**
   * One group, or none. `country` is the country of the request's IP address, from Cloudflare
   * (`cf.country`), or `""`. Rows stored before 2026-12-08 hold the phone's language region.
   */
  by?: "platform" | "country";
};

/**
 * The answer of `players.unique`. A group whose every `player_days` row counted has a version
 * ending in `-dev` is a debug row: its players are a number also under 5, and it carries
 * `debug: true`. `playersWhy` is `"few"` for a group under 5, and `"filter"` for the one row of a
 * query filtered by `crashed` while the deployment does not measure crashes.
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
    playersWhy: "few" | "filter" | null;
    /** `true` on a debug row; absent otherwise. */
    debug?: true;
  }[];
  /** `["crashed"]` when the query asked for players with a crash and crashes are not measured. */
  unmeasured?: string[];
};

/**
 * One day of a player: in `days` a held day, the day the server stored a packet of the player on;
 * in `calendar` a played day, the day a record of the player happened on (server time).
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
 * One day of the calendar of one accepted packet: a day a record of it happened on, by server time
 * (`calendarOf`), with the flags of the records that fell on it.
 *
 * @example
 * const day: CalendarDay = { day: "2026-12-12", crashed: true, paid: false };
 */
export type CalendarDay = {
  /** UTC day. */
  day: string;
  /** A `session.end` whose status is a crash fell on it. */
  crashed: boolean;
  /** A `purchase.done` fell on it. */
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
  /**
   * Country of the request's IP address, from Cloudflare (`cf.country`), or `""`. Rows stored
   * before 2026-12-08 hold the phone's language region.
   */
  country: string;
};

/**
 * One player as `players.get` returns it.
 *
 * @example
 * const view: PlayerView = { ...player, days: [{ day: "2026-12-13", version: "1.0.3", crashed: false, paid: false }], calendar: [{ day: "2026-12-12", version: "1.0.3", crashed: true, paid: false }, { day: "2026-12-13", version: "1.0.3", crashed: false, paid: false }] };
 */
export type PlayerView = PlayerRow & {
  /** The held days: the days the server stored a packet of the player on. */
  days: PlayerDay[];
  /**
   * The played days, one cell a day by the server time of the records, sorted by day: the
   * `player_calendar` rows, and the held days up to the first retention run of a server that
   * writes the calendar (all of them before it), flags OR-ed.
   */
  calendar: PlayerDay[];
  /** `["crashed"]` when crashes are not measured: `crashed` of every day is then `false` and says nothing. */
  unmeasured?: string[];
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
 * const part: PlayerExport = { player, days: [], calendar: [{ day: "2026-12-12", version: "1.0.3", crashed: true, paid: false }], packets: [], issues: [], more: false };
 */
export type PlayerExport = {
  /** The player row. */
  player: PlayerRow;
  /** The held days. */
  days: PlayerDay[];
  /** The played days, as `PlayerView.calendar`, on every call. */
  calendar: PlayerDay[];
  /** The held packets of this call. */
  packets: StoredPacket[];
  /** The player's issue pairs, on the last call; `[]` before it. */
  issues: IssuePair[];
  /** Whether another call follows. */
  more: boolean;
  /** The cursor of the next call, when `more`. */
  cursor?: string;
  /** `["crashed"]` on every call when crashes are not measured, as in `PlayerView`. */
  unmeasured?: string[];
};

/**
 * The two texts a packet statement reads for the issue ids of its records, as D1 returns them.
 * Never part of an answer: the raw fingerprints of a packet are not part of any row.
 *
 * @example
 * const links: IssueLinks = { errors: '[{"raw":"9f2c41aa…","type":"TypeError","message":"x is undefined","frames":["…"],"screen":"board","count":2,"index":1}]', issues: '{"9f2c41aa…":41}' };
 */
export type IssueLinks = {
  /** The packet's `errors` column: its error entries as JSON, or `null` for a packet without. */
  errors: string | null;
  /**
   * Raw fingerprint → issue number or `null`, as one JSON object, for the first `limits.errors`
   * entries of the packet; `{}` for a packet without errors.
   */
  issues: string | null;
};

/**
 * A held packet of one player with the columns a history row needs.
 *
 * @example
 * const held: HeldPacket = { id: 41_230, day: "2026-12-05", version: "1.0.3", platform: "android", os: "14", device: "SM-A266B", ramGb: 4, session: "s-91c2", packet: stored, links: { errors: null, issues: "{}" } };
 */
export type HeldPacket = {
  /** The packet's row id. */
  id: number;
  /** The server day. */
  day: string;
  /** The app version. */
  version: string;
  /** The platform. */
  platform: Platform;
  /** The OS version. */
  os: string;
  /** The phone model. */
  device: string | null;
  /** Device memory in GB. */
  ramGb: number | null;
  /** The session id. */
  session: string;
  /** The packet as stored, without its `player` block, with `receivedAt`. */
  packet: StoredPacket;
  /**
   * The texts its issue ids are worked out from; absent when the statement did not read them,
   * and every row of the packet then reads `issue: null`.
   */
  links?: IssueLinks;
};

/**
 * One call of the players module for `players.history`: held packets, newest first.
 *
 * @example
 * const trail: PlayerTrail = { range: { from: "2026-11-11", to: "2026-12-12" }, packets: [packet], more: true, cursor: "50001" };
 */
export type PlayerTrail = {
  /** The first and the last held day, or `null`. */
  range: Range | null;
  /** The packets of this call, newest first. */
  packets: HeldPacket[];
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
 * What the players module gives the read API: the unique players of a range and the four reads
 * of one player by the exact id (get, export, history, delete), each over the game database of the
 * call.
 *
 * @example
 * const view = await players.get(scope.database, "Qm3x0c1bq7yJfT2aV9dKzA", "2026-12-13");
 */
export type PlayersModule = {
  /** Whether a range of days is longer than a `players.unique` range may be, both days counted. */
  isTooLong(from: string, to: string): boolean;
  /** The `player_days` rows a `players.unique` of the range will read. */
  uniqueRows(database: D1Database, query: UniqueQuery): Promise<number>;
  /** `players.unique` from `player_days` at query time. */
  unique(database: D1Database, query: UniqueQuery): Promise<UniqueAnswer>;
  /**
   * `players.get`: the row, the held days and the calendar of the played days, or `undefined`.
   * `today` (server UTC day) picks the 33 days the calendar is read on.
   */
  get(database: D1Database, id: string, today: string): Promise<PlayerView | undefined>;
  /** `players.export`: one call of what is held of a player, the calendar on every call. */
  export(
    database: D1Database,
    id: string,
    today: string,
    cursor?: string
  ): Promise<PlayerExport | "bad-cursor" | undefined>;
  /**
   * `players.history`: one call of the held packets of a player, newest first, at most
   * `searchPagePackets` packets and `playerCallIds` ids; `undefined` as `get`, `"bad-cursor"` for a
   * cursor that is not an id. It reads no calendar.
   */
  history(
    database: D1Database,
    id: string,
    cursor?: string
  ): Promise<PlayerTrail | "bad-cursor" | undefined>;
  /**
   * `players.delete`: one batch a call over the same id ranges as `export`; the last call also
   * deletes the id's `player_calendar` rows.
   */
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
 * const facts: PlayerFacts = { packet: "p-7f3a", player: "Qm3x0c1bq7yJfT2aV9dKzA", receivedAt: 1796472000000, day: "2026-12-05", week: "2026-W49", month: "2026-12", version: "1.0.3", platform: "android", country: "UA", sample: 1, crashed: false, paid: true, calendar: [{ day: "2026-12-05", crashed: false, paid: true }] };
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
  /** The country of the request's IP address (`cf.country`), or `""`; never `from.region`. */
  country: string;
  /** `session.sample`. */
  sample: number;
  /** `flags.crashed` of the check. */
  crashed: boolean;
  /** `flags.paid` of the check. */
  paid: boolean;
  /**
   * The played days of the packet by the server time of its records (`calendarOf`): 1 or 2
   * entries, oldest first. Keyed by these days, not by the stored day.
   */
  calendar: CalendarDay[];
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
  /** The `funnel_steps` rows, the scratch rows included. */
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

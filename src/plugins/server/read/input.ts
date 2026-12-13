/**
 * @file The hand-written input guards of the read methods (spec 02 "read", step 2; no validation
 * library). Input comes from the console's request body, so each guard narrows `unknown`; a guard
 * that fails answers `400` `bad-input`.
 */
import type { Platform } from "../../../protocol";
import { rowIdPattern } from "../store";
import type { AuditQuery, Filters, ProjectInput, Range, UniqueQuery } from "../types";
import { historyKinds } from "./history";
import { byKeysOf, shapeOf } from "./roles";
import type {
  BudgetInput,
  ControlInput,
  HealthQuery,
  HistoryInput,
  IssueInput,
  IssueStatusInput,
  IssuesQuery,
  KeyInput,
  MetricsQuery,
  PacketInput,
  PlayerIdInput,
  PlayerInput,
  RangeInput,
  RecordInput,
  RecordsQuery,
  RetentionInput,
  RunInput,
  RunKind,
  SchemaRegistration,
  SummaryInput
} from "./types";

/** A body field by field, before its fields are checked. */
type Fields = Partial<Record<string, unknown>>;

const dayPattern = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const weekPattern = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
/** A player id: 22 base64url characters (N25), as `isPacket` of the protocol checks it. */
const playerPattern = /^[\w-]{22}$/;
const platforms: ReadonlySet<unknown> = new Set<Platform>(["android", "ios", "web"]);
const windows: ReadonlySet<unknown> = new Set(["day", "week", "month"]);
const healthGroups: ReadonlySet<unknown> = new Set(["day", "version", "device", "ramGb", "screen"]);
const issueStatuses: ReadonlySet<unknown> = new Set(["new", "open", "fixed", "ignored"]);
const listedStatuses: ReadonlySet<unknown> = new Set([...issueStatuses, "returned"]);
const issueSorts: ReadonlySet<unknown> = new Set(["last", "sessions", "first"]);
const lowestSeverities: ReadonlySet<unknown> = new Set(["warn", "error"]);
const uniqueGroups: ReadonlySet<unknown> = new Set(["platform", "country"]);
const runKinds: ReadonlySet<unknown> = new Set<RunKind>(["hourly", "daily", "retention", "forget"]);

/**
 * Whether a value is a plain object whose fields can be read.
 *
 * @param value - The value.
 * @returns Whether it is an object and not a list.
 */
function isFields(value: unknown): value is Fields {
  return (
    typeof value === "object" && value !== undefined && value !== null && !Array.isArray(value)
  );
}

/**
 * Whether a value is text with at least one character.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Whether a value is a list of texts.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => isText(item));
}

/**
 * Whether a filter value is absent, one accepted value, or a non-empty list of them.
 *
 * @param value - The filter value.
 * @param accepted - The test of one value.
 * @returns Whether it is.
 */
function isOneOrList(value: unknown, accepted: (item: unknown) => boolean): boolean {
  if (value === undefined || accepted(value)) return true;
  return Array.isArray(value) && value.length > 0 && value.every(item => accepted(item));
}

/**
 * Whether a value is a range of UTC days, the first not after the last.
 *
 * @param value - The value.
 * @returns Whether it is.
 * @example
 * isRange({ from: "2026-12-01", to: "2026-12-05" }); // true
 */
export function isRange(value: unknown): value is Range {
  if (!isFields(value) || typeof value.from !== "string" || typeof value.to !== "string") {
    return false;
  }
  return dayPattern.test(value.from) && dayPattern.test(value.to) && value.from <= value.to;
}

/**
 * Whether a value is absent or valid filters.
 *
 * @param value - The value.
 * @returns Whether it is.
 * @example
 * isFilters({ version: ["1.0.2", "1.0.3"], platform: "android" }); // true
 */
export function isFilters(value: unknown): value is Filters | undefined {
  if (value === undefined) return true;
  if (!isFields(value)) return false;
  const week = value.installWeek;
  return (
    isOneOrList(value.version, isText) &&
    isOneOrList(value.platform, item => platforms.has(item)) &&
    isOneOrList(value.country, item => typeof item === "string") &&
    (week === undefined || (typeof week === "string" && weekPattern.test(week)))
  );
}

/**
 * Whether the input names a project and a range: the input of `quality.summary`.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isSummaryInput({ project: "mm7k2", range: { from: "2026-12-01", to: "2026-12-05" } }); // true
 */
export function isSummaryInput(input: unknown): input is SummaryInput {
  return isFields(input) && namesRange(input);
}

/**
 * Whether the fields name a project and a range.
 *
 * @param fields - The fields.
 * @returns Whether they do.
 */
function namesRange(fields: Fields): boolean {
  return isText(fields.project) && isRange(fields.range);
}

/**
 * Whether the input is a `metrics.query`: a metric, valid filters, a `by` of names the metric
 * accepts, and a known window.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isMetricsQuery({ project: "mm7k2", metric: "dist.load", range, by: ["currency"] }); // false: dist.load has no currency
 */
export function isMetricsQuery(input: unknown): input is MetricsQuery {
  if (!isFields(input) || !namesRange(input)) return false;
  const { metric, filters, by, window } = input;
  if (!isText(metric) || !isFilters(filters)) return false;
  if (window !== undefined && !windows.has(window)) return false;
  if (by === undefined) return true;
  const accepted = byKeysOf(shapeOf(metric));
  return isTextList(by) && by.every(name => accepted.includes(name));
}

/**
 * Whether the input is a `sessions.health` query: valid filters and a `by` of one group or
 * exactly `["day", "version"]`.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isHealthQuery({ project: "mm7k2", range, by: ["version", "day"] }); // false: the pair is ["day", "version"]
 */
export function isHealthQuery(input: unknown): input is HealthQuery {
  if (!isFields(input) || !namesRange(input) || !isFilters(input.filters)) return false;
  const by = input.by;
  if (!Array.isArray(by)) return false;
  if (by.length === 2) return by[0] === "day" && by[1] === "version";
  return by.length === 1 && healthGroups.has(by[0]);
}

/**
 * Whether a value is absent or text with at least one character.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isOptionalText(value: unknown): boolean {
  return value === undefined || isText(value);
}

/**
 * Whether a value is a whole number of at least 1.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/**
 * Whether a value is absent or passes a test.
 *
 * @param value - The value.
 * @param test - The test of a present value.
 * @returns Whether it is.
 */
function isAbsentOr(value: unknown, test: (present: unknown) => boolean): boolean {
  return value === undefined || test(value);
}

/**
 * Whether a value is an object: the input of `projects.list`, which takes nothing.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isNothing({}); // true
 */
export function isNothing(input: unknown): input is Record<string, never> {
  return isFields(input);
}

/**
 * Whether the input names a project.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isProjectInput({ project: "mm7k2" }); // true
 */
export function isProjectInput(input: unknown): input is ProjectInput {
  return isFields(input) && isText(input.project);
}

/**
 * Whether the input is a `projects.setControl`: `collect` a boolean, `sample` a whole number of
 * at least 1, `off` a list of family names, each optional.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isControlInput({ project: "mm7k2", control: { sample: 0 } }); // false
 */
export function isControlInput(input: unknown): input is ControlInput {
  if (!isProjectInput(input) || !("control" in input)) return false;
  const control: unknown = input.control;
  return (
    isFields(control) &&
    isAbsentOr(control.collect, value => typeof value === "boolean") &&
    isAbsentOr(control.sample, isCount) &&
    isAbsentOr(control.off, isTextList)
  );
}

/**
 * Whether the input is a `projects.setBudget`: packets a day, a whole number of at least 1.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isBudgetInput({ project: "mm7k2", budget: 30_000 }); // true
 */
export function isBudgetInput(input: unknown): input is BudgetInput {
  return isProjectInput(input) && "budget" in input && isCount(input.budget);
}

/**
 * Whether the input is a `projects.run`: `kinds` a list of one to four distinct run kinds.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isRunInput({ project: "mm7k2", kinds: ["forget", "retention", "daily", "hourly"] }); // true
 */
export function isRunInput(input: unknown): input is RunInput {
  if (!isProjectInput(input) || !("kinds" in input)) return false;
  const kinds: unknown = input.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0) return false;
  return kinds.every(kind => runKinds.has(kind)) && new Set(kinds).size === kinds.length;
}

/**
 * Whether the input is a `projects.setRetention`: each term a whole number of at least 1 and
 * `archive` a boolean, each optional. `archive: true` passes here and is refused by the method.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isRetentionInput({ project: "mm7k2", retention: { hotDays: 14 } }); // true
 */
export function isRetentionInput(input: unknown): input is RetentionInput {
  if (!isProjectInput(input) || !("retention" in input)) return false;
  const terms: unknown = input.retention;
  if (!isFields(terms)) return false;
  const counts = [terms.hotDays, terms.months, terms.maxBytes, terms.auditDays];
  return (
    counts.every(value => isAbsentOr(value, isCount)) &&
    isAbsentOr(terms.archive, value => typeof value === "boolean")
  );
}

/**
 * Whether the input names a project and a key: the input of `projects.retireKey`.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isKeyInput({ project: "mm7k2", key: "pk_3f9a" }); // true
 */
export function isKeyInput(input: unknown): input is KeyInput {
  return isProjectInput(input) && "key" in input && isText(input.key);
}

/**
 * Whether the input names a project and carries schema data as an object; the data itself is
 * checked by `schemaProblems`.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isSchemaRegistration({ project: "mm7k2", data: { version: "1-0-0" } }); // true
 */
export function isSchemaRegistration(input: unknown): input is SchemaRegistration {
  return isProjectInput(input) && "data" in input && isFields(input.data);
}

/**
 * Whether the input names a project, a range and an optional cursor: the input of
 * `quality.quarantine`.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isRangeInput({ project: "mm7k2", range: { from: "2026-12-05", to: "2026-12-05" }, cursor: "2026-12-04" }); // true
 */
export function isRangeInput(input: unknown): input is RangeInput {
  return isFields(input) && namesRange(input) && isOptionalText(input.cursor);
}

/**
 * Whether the input is an `issues.list`: a range, filters of the columns `issue_days` has (version
 * and platform), statuses, a sort and a cursor.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isIssuesQuery({ project: "mm7k2", range, sort: "sessions", filters: { country: "UA" } }); // false: issues have no country
 */
export function isIssuesQuery(input: unknown): input is IssuesQuery {
  if (!isFields(input) || !namesRange(input) || !isFilters(input.filters)) return false;
  const { filters, status, sort, cursor } = input;
  if (isFields(filters) && (filters.country !== undefined || filters.installWeek !== undefined)) {
    return false;
  }
  const statuses = Array.isArray(status) && status.every(item => listedStatuses.has(item));
  return (status === undefined || statuses) && issueSorts.has(sort) && isOptionalText(cursor);
}

/**
 * Whether the input is an `audit.list`: a range, an actor and a project to keep, and a cursor that
 * is a row id.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isAuditQuery({ range: { from: "2026-12-01", to: "2026-12-05" }, actor: "anna@kitto.studio" }); // true
 */
export function isAuditQuery(input: unknown): input is AuditQuery {
  if (!isFields(input) || !isRange(input.range)) return false;
  const { actor, project, cursor } = input;
  return (
    isOptionalText(actor) &&
    isOptionalText(project) &&
    (cursor === undefined || (typeof cursor === "string" && rowIdPattern.test(cursor)))
  );
}

/**
 * Whether the input names a project and an issue.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isIssueInput({ project: "mm7k2", issue: "41" }); // true
 */
export function isIssueInput(input: unknown): input is IssueInput {
  return isProjectInput(input) && "issue" in input && isText(input.issue);
}

/**
 * Whether the input is an `issues.setStatus`: a status a person may set (`returned` is the
 * server's).
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isIssueStatusInput({ project: "mm7k2", issue: "41", status: "returned" }); // false
 */
export function isIssueStatusInput(input: unknown): input is IssueStatusInput {
  return isIssueInput(input) && "status" in input && issueStatuses.has(input.status);
}

/**
 * Whether a value is a player id.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isPlayer(value: unknown): value is string {
  return typeof value === "string" && playerPattern.test(value);
}

/**
 * Whether a value is absent or a player id.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isOptionalPlayer(value: unknown): boolean {
  return value === undefined || isPlayer(value);
}

/**
 * Whether the input is a `records.search`: a range, filters, and the optional record name,
 * lowest severity (`warn` or `error`), writer, phone model, exact player id and cursor.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isRecordsQuery({ project: "mm7k2", range, sev: "info" }); // false: warn and error only
 */
export function isRecordsQuery(input: unknown): input is RecordsQuery {
  if (!isFields(input) || !namesRange(input) || !isFilters(input.filters)) return false;
  const texts = [input.name, input.by, input.device, input.cursor];
  return (
    texts.every(value => isOptionalText(value)) &&
    isAbsentOr(input.sev, value => lowestSeverities.has(value)) &&
    isOptionalPlayer(input.player)
  );
}

/**
 * Whether the input names a project and a packet by its own id.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isPacketInput({ project: "mm7k2", packet: "p-7f3a" }); // true
 */
export function isPacketInput(input: unknown): input is PacketInput {
  return isProjectInput(input) && "packet" in input && isText(input.packet);
}

/**
 * Whether the input is a `records.get`: a packet by its own id and an own `index` that is a safe
 * whole number from 0. No upper bound: an index past the end of the packet is `404`, not `400`. A
 * text index is refused, so `records["2"]` never reads a record and the audit row holds a number.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isRecordInput({ project: "mm7k2", packet: "p-7f3a", index: 2 }); // true
 * isRecordInput({ project: "mm7k2", packet: "p-7f3a", index: "2" }); // false: the route makes a number of plain decimal text only
 */
export function isRecordInput(input: unknown): input is RecordInput {
  // The `"index" in input` check only narrows the type; `Object.hasOwn` is the real test.
  if (!isPacketInput(input)) return false;
  if (!Object.hasOwn(input, "index") || !("index" in input)) return false;
  const { index } = input;
  return typeof index === "number" && Number.isSafeInteger(index) && index >= 0;
}

/**
 * Whether the filters of `players.unique` are valid: a value or a list for `version`,
 * `platform`, `country`, and `true` for `paid`, `crashed`.
 *
 * @param value - The filters.
 * @returns Whether they are.
 */
function isUniqueFilters(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isFields(value)) return false;
  return (
    isOneOrList(value.version, isText) &&
    isOneOrList(value.platform, item => platforms.has(item)) &&
    isOneOrList(value.country, item => typeof item === "string") &&
    isAbsentOr(value.paid, flag => flag === true) &&
    isAbsentOr(value.crashed, flag => flag === true)
  );
}

/**
 * Whether the input is a `players.unique`: two days in order, the filters and one group or none.
 * The length of the range is checked by the method (`400` `range`).
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isUniqueQuery({ project: "mm7k2", from: "2026-12-01", to: "2026-12-05", by: "platform" }); // true
 */
export function isUniqueQuery(input: unknown): input is UniqueQuery {
  return (
    isProjectInput(input) &&
    "from" in input &&
    "to" in input &&
    isRange({ from: input.from, to: input.to }) &&
    isUniqueFilters("filters" in input ? input.filters : undefined) &&
    isAbsentOr("by" in input ? input.by : undefined, value => uniqueGroups.has(value))
  );
}

/**
 * Whether the input names a project and a player by the exact id: the input of `players.get`.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isPlayerIdInput({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }); // true
 */
export function isPlayerIdInput(input: unknown): input is PlayerIdInput {
  return isProjectInput(input) && "id" in input && isPlayer(input.id);
}

/**
 * Whether the input names a player by the exact id with an optional cursor: the input of
 * `players.export` and `players.delete`.
 *
 * @param input - The input.
 * @returns Whether it does.
 * @example
 * isPlayerInput({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA", cursor: "50001" }); // true
 */
export function isPlayerInput(input: unknown): input is PlayerInput {
  return isPlayerIdInput(input) && isOptionalText("cursor" in input ? input.cursor : undefined);
}

/**
 * Whether a value is absent or a list of one to six distinct history kinds.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isHistoryKinds(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length === 0) return false;
  const known: readonly unknown[] = historyKinds;
  return value.every(kind => known.includes(kind)) && new Set(value).size === value.length;
}

/**
 * Whether the input is a `players.history`: the exact id as `player`, a cursor that is a row id
 * (1 to 16 digits, so a player id pasted there never reaches the audit row), and one to six
 * distinct kinds, each optional.
 *
 * @param input - The input.
 * @returns Whether it is.
 * @example
 * isHistoryInput({ project: "mm7k2", player: "Qm3x0c1bq7yJfT2aV9dKzA", cursor: "50001", kinds: ["purchase"] }); // true
 */
export function isHistoryInput(input: unknown): input is HistoryInput {
  if (!isProjectInput(input) || !("player" in input) || !isPlayer(input.player)) return false;
  const cursor = "cursor" in input ? input.cursor : undefined;
  const kinds = "kinds" in input ? input.kinds : undefined;
  return (
    isAbsentOr(cursor, value => typeof value === "string" && rowIdPattern.test(value)) &&
    isHistoryKinds(kinds)
  );
}

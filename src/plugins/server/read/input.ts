/**
 * @file The hand-written input guards of the read methods (spec 02 "read", step 2; no validation
 * library). Input comes from the console's request body, so each guard narrows `unknown`; a guard
 * that fails answers `400` `bad-input`.
 */
import type { Platform } from "../../../protocol";
import type { Filters, HealthQuery, MetricsQuery, Range, SummaryInput } from "../types";
import { byKeysOf, shapeOf } from "./roles";

/** A body field by field, before its fields are checked. */
type Fields = Partial<Record<string, unknown>>;

const dayPattern = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const weekPattern = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const platforms: ReadonlySet<unknown> = new Set<Platform>(["android", "ios", "web"]);
const windows: ReadonlySet<unknown> = new Set(["day", "week", "month"]);
const healthGroups: ReadonlySet<unknown> = new Set(["day", "version", "device", "ramGb", "screen"]);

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
 * The values of a filter as a list: none, one, or the list given.
 *
 * @param value - The filter value.
 * @returns The list.
 * @example
 * listOf("android"); // ["android"]
 */
export function listOf<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

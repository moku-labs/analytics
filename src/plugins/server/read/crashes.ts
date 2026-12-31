/**
 * @file Crash numbers that are not measured (change 2026-12-30-honest-ends): while
 * `config.crashesMeasured` is `false` no game can report a session that ended `crashed`, so a crash
 * number would say "none" of something nobody counted. Each function takes the answer of a read as
 * the query gave it and returns it without its crash numbers, with the names of those in
 * `unmeasured`, never a zero in their place. `uniqueWithoutCrashes` alone takes the query and builds
 * the answer, because nothing is read for it. Pure; `read/api.ts`, `read/players.ts` and
 * `read/projects.ts` decide when they run.
 */
import { missing, none } from "../suppress";
import type { PlayerDay, UniqueAnswer, UniqueQuery } from "../types";
import type { HealthAnswer, HealthRow, MetricsAnswer, TodayCard } from "./types";

/**
 * The metrics that hold crash numbers: players with a crash, and crashes by device, memory and
 * screen. Cells an older server made from an `abnormal` end may still be stored under them.
 */
const crashMetrics: ReadonlySet<string> = new Set([
  "players.crashed",
  "sessions.crashDevice",
  "sessions.crashRam",
  "sessions.crashScreen"
]);

/**
 * `sessions.health` without its crash numbers: no `crashFree` on a row (a console draws an absent
 * value as "no data"), the two player values `null` where the row had them, and `status` as
 * counted. The 0 of `status.crashed` is named too.
 *
 * @param answer - The answer of the query.
 * @returns The answer without crash numbers.
 * @example
 * healthWithoutCrashes(answer).rows[0]?.crashedPlayers; // null
 */
export function healthWithoutCrashes(answer: HealthAnswer): HealthAnswer {
  const rows = answer.rows.map(
    ({ crashFree: _crashFree, ...row }): HealthRow => ({
      ...row,
      ...("crashedPlayers" in row ? { crashedPlayers: none } : {}),
      ...("crashFreePlayers" in row ? { crashFreePlayers: none } : {})
    })
  );
  const unmeasured = ["crashFree", "crashedPlayers", "crashFreePlayers", "status.crashed"];
  return { ...answer, rows, unmeasured };
}

/**
 * `metrics.query` of a crash metric (`crashMetrics`) without its rows and with its name in
 * `unmeasured`; the answer of any other metric as it is.
 *
 * @param answer - The answer of the query.
 * @returns The answer without crash numbers.
 * @example
 * metricWithoutCrashes(answer); // { metric: "players.crashed", rows: [], unmeasured: ["players.crashed"], … }
 */
export function metricWithoutCrashes(answer: MetricsAnswer): MetricsAnswer {
  if (!crashMetrics.has(answer.metric)) return answer;
  return { ...answer, rows: [], unmeasured: [answer.metric] };
}

/**
 * The answer of a `players.unique` filtered by `crashed`: no value and why, or no row when the
 * query groups. It needs no read.
 *
 * @param query - The checked query.
 * @returns The answer.
 * @example
 * uniqueWithoutCrashes({ project: "mm7k2", from: "2026-12-03", to: "2026-12-05", filters: { crashed: true } }).rows; // [{ players: null, playersWhy: "filter" }]
 */
export function uniqueWithoutCrashes(query: UniqueQuery): UniqueAnswer {
  const row = { ...missing("filter"), playersWhy: "filter" as const };
  return { estimated: false, rows: query.by ? [] : [row], unmeasured: ["crashed"] };
}

/**
 * Today's card without its share of players with no crash.
 *
 * @param card - The card.
 * @returns The card without crash numbers.
 * @example
 * entry.card = ctx.config.crashesMeasured ? card : cardWithoutCrashes(card);
 */
export function cardWithoutCrashes(card: TodayCard): TodayCard {
  return { ...card, crashFreePlayers: none, unmeasured: ["crashFreePlayers"] };
}

/**
 * Days of a player with no crash mark.
 *
 * @param days - The days.
 * @returns The same days with `crashed` `false`.
 */
function unmarked(days: readonly PlayerDay[]): PlayerDay[] {
  return days.map(day => ({ ...day, crashed: false }));
}

/**
 * One player's view or export without crash marks: `crashed` stays a boolean, `false` on every day
 * of `days` and `calendar`. A mark stored from an `abnormal` end by an older server is not shown.
 *
 * @param part - The view, or one call of the export.
 * @returns The same without crash marks.
 * @example
 * playerWithoutCrashes(view).days.some(day => day.crashed); // false
 */
export function playerWithoutCrashes<T extends { days: PlayerDay[]; calendar: PlayerDay[] }>(
  part: T
): T & { unmeasured: string[] } {
  return {
    ...part,
    days: unmarked(part.days),
    calendar: unmarked(part.calendar),
    unmeasured: ["crashed"]
  };
}

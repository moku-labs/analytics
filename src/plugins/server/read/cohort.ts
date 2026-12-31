/**
 * @file `metrics.query` over install weeks (spec 04): `progress.cohort`, the players of a week
 * seen on each step within the days counted, from `funnel_steps` (at most the first 28 days
 * after the week began; an estimate when the night counted part of the players); and
 * `players.retention`, `cohort` and `returned` of each install week and day N from
 * `metrics_detail`, also `returned: 0` for a day N that is counted and nobody returned on. A
 * return is filed by the version, platform and country the player started with, as the cohort is,
 * so a filter holds the same people in both. The weeks are those of the range's days; a row's `day` is its week's Monday.
 * A `players.retention` row whose every cell (returned and cohort) is of a debug build is shown
 * with `debug: true` (delta P1); any other row is judged by the players of its cells of real
 * versions. A `progress.cohort` value none of whose players is real (`funnel_steps.real`) is shown
 * with `debug: true` too; any other is judged by its real players.
 */
import { funnelDays, retentionDays } from "../bounds";
import { addDays, dayOf, isoWeek } from "../calendar";
import { rowsOf, whereOf } from "../sql";
import {
  debugKey,
  debugSql,
  missing,
  none,
  type PlayersValue,
  playersShown,
  realSql,
  shown
} from "../suppress";
import { ignoredOf } from "./cells";
import { dayStatements, daysOf, detailOf, sampled } from "./days";
import type { MetricRow, MetricsAnswer, MetricsQuery } from "./types";

/**
 * One stored funnel value; `real` is its players none of whose counted packets came from a debug
 * version.
 */
type FunnelCell = {
  week: string;
  track: string;
  step: string;
  players: number;
  behind: number;
  real: number;
  estimated: number;
};

/** The last night the funnel was counted, and how. */
type FunnelNight = { day: string; funnel: string };

/**
 * One summed cell of `metrics_detail` by install week (and day N); `debug` is 1 when every cell
 * summed has a debug version, `real` the `sessions` (players) of the cells of real versions, `first`
 * and `last` the earliest and the latest day of the cells.
 */
type WeekCell = {
  week: string;
  dayN: string;
  first: string;
  last: string;
  count: number;
  sessions: number;
  real: number;
  debug: number;
};

/** A day whose detail is not full: `folded`, or `none` when it was never written. */
type DayDetail = { day: string; detail: string };

/**
 * The Monday of an ISO week.
 *
 * @param week - The week, `YYYY-Www`.
 * @returns Its Monday, `YYYY-MM-DD`.
 * @example
 * mondayOf("2026-W49"); // "2026-11-30"
 */
export function mondayOf(week: string): string {
  const january4 = Date.UTC(Number(week.slice(0, 4)), 0, 4);
  const weekday = (new Date(january4).getUTCDay() + 6) % 7;
  return addDays(dayOf(january4), (Number(week.slice(6)) - 1) * 7 - weekday);
}

/**
 * The first and last install week of a query: the weeks of its range, narrowed to the
 * `installWeek` filter.
 *
 * @param query - The query.
 * @returns The weeks, both included.
 */
function weeksOf(query: MetricsQuery): { first: string; last: string } {
  const only = query.filters?.installWeek;
  if (only) return { first: only, last: only };
  return { first: isoWeek(query.range.from), last: isoWeek(query.range.to) };
}

/**
 * The group values of a stored funnel value: week, track, step and event.
 *
 * @param cell - The stored value.
 * @returns The values by group name.
 */
function funnelValues(cell: FunnelCell): Record<string, string> {
  const colon = cell.step.indexOf(":");
  return {
    installWeek: cell.week,
    track: cell.track,
    step: colon === -1 ? cell.step : cell.step.slice(0, colon),
    event: colon === -1 ? "" : cell.step.slice(colon + 1)
  };
}

/**
 * The player value of one funnel row: `"filter"` when it folds several stored values,
 * `"allowance"` for a week still open when the last night counted nothing, else the value under the
 * under-5 rule: shown with `debug: true` when none of its players is real, judged by the real ones
 * otherwise. A value that is not given carries no `debug`.
 *
 * @param members - The stored values the row folds.
 * @param night - The last night the funnel was counted.
 * @returns The value, with the `debug` key of a debug value.
 */
function funnelPlayers(
  members: readonly FunnelCell[],
  night: FunnelNight | undefined
): PlayersValue & { debug?: true } {
  const [only] = members;
  if (!only || members.length > 1) return missing("filter");
  const open = night && mondayOf(only.week) >= addDays(night.day, -funnelDays);
  if (open && night.funnel === "allowance") return missing("allowance");
  const debug = only.real === 0 && only.behind > 0;
  return { ...playersShown(only.players, { debug, real: only.real }), ...debugKey(debug) };
}

/**
 * The stored funnel values grouped by the `by` names (`day` excluded): one group per row of the
 * answer, in the order the first value of each group appears.
 *
 * @param cells - The stored values.
 * @param by - The group names.
 * @returns The members of each group, by the group's key.
 */
function groupFunnel(
  cells: readonly FunnelCell[],
  by: readonly string[]
): Map<string, FunnelCell[]> {
  const groups = new Map<string, FunnelCell[]>();
  for (const cell of cells) {
    const values = funnelValues(cell);
    const key = by.map(name => values[name]).join("\u001F");
    groups.set(key, [...(groups.get(key) ?? []), cell]);
  }
  return groups;
}

/**
 * Answers `progress.cohort` from `funnel_steps`, in one `batch()`.
 *
 * @param database - The game database.
 * @param query - A checked query of `progress.cohort`.
 * @returns The answer; `version`, `platform` and `country` are not applied.
 * @example
 * await queryCohort(database, { project, metric: "progress.cohort", range, by: ["installWeek", "step"] });
 */
export async function queryCohort(
  database: D1Database,
  query: MetricsQuery
): Promise<MetricsAnswer> {
  // Read the stored values, the last funnel night and the days of the range in one batch.
  const weeks = weeksOf(query);
  const [cells, last, days, through] = await database.batch([
    database
      .prepare(
        "SELECT week, track, step, players, behind, real, estimated FROM funnel_steps WHERE week >= ?1 AND week <= ?2 ORDER BY week, track, step"
      )
      .bind(weeks.first, weeks.last),
    database.prepare(
      "SELECT day, funnel FROM days WHERE funnel IS NOT NULL ORDER BY day DESC LIMIT 1"
    ),
    ...dayStatements(database, query.range)
  ]);
  const [night] = rowsOf<FunnelNight>(last);

  // Group the stored values into the rows asked for.
  const by = (query.by ?? []).filter(name => name !== "day");
  const groups = groupFunnel(rowsOf<FunnelCell>(cells), by);

  // Build one row per group; the answer is an estimate when a shown value is.
  const rows: MetricRow[] = [];
  let estimated = false;
  for (const members of groups.values()) {
    const [first] = members;
    if (!first) continue;
    const values = funnelValues(first);
    const row: MetricRow = { day: mondayOf(first.week) };
    for (const name of by) row[name] = values[name] ?? "";
    const players = funnelPlayers(members, night);
    estimated ||= players.players !== none && first.estimated === 1;
    rows.push({ ...row, ...players });
  }

  // Assemble the answer with what the days of the range say about it.
  const known = daysOf(days, through);
  return {
    metric: query.metric,
    estimated: estimated || sampled(known.days),
    detail: detailOf(known.days, known.through),
    ignored: ignoredOf(query.filters, ["version", "platform", "country"]),
    rows
  };
}

/**
 * The days N of an install week that have a row: those with a return cell, and those of
 * `retentionDays` counted in full for the whole cohort, from N days after the week's first new
 * player to N days after its last. For these no return cell means that nobody returned; with one of
 * the days not reached, missed or folded there is no row, so 0 is never said of a player nobody
 * counted. A day no packet came on has nothing to count and is not in `uncounted`.
 *
 * @param returned - The return cells of the week, by N.
 * @param cohort - The week's new players, if any were counted.
 * @param through - The last day whose detail is written.
 * @param uncounted - The days up to `through` whose detail is not full, at least those on which the
 * week can return.
 * @returns The days N, ascending.
 */
function daysWithRow(
  returned: ReadonlyMap<string, WeekCell>,
  cohort: WeekCell | undefined,
  through: string,
  uncounted: readonly DayDetail[]
): string[] {
  const isCounted = ({ first, last }: WeekCell, dayN: number) => {
    const [from, to] = [addDays(first, dayN), addDays(last, dayN)];
    return to <= through && !uncounted.some(({ day }) => day >= from && day <= to);
  };
  const counted = cohort ? retentionDays.filter(dayN => isCounted(cohort, dayN)) : [];
  const days = new Set([...returned.keys(), ...counted.map(String)]);
  return [...days].toSorted((left, right) => Number(left) - Number(right));
}

/**
 * The days after a range on which a player of its weeks could return and whose detail was never
 * written. `detail.missing` names them for `players.retention`, whose rows lack the returns of
 * these days.
 *
 * @param uncounted - The days whose detail is not full, ascending, up to the last day of return.
 * @param to - The last day of the range.
 * @returns The missed days, ascending.
 */
function missedReturns(uncounted: readonly DayDetail[], to: string): string[] {
  return uncounted.filter(({ day, detail }) => detail === "none" && day > to).map(({ day }) => day);
}

/**
 * One row of `players.retention`: the week's cohort and those who returned on day N, 0 without a
 * return cell. Without one the row is judged as its cohort is: a hidden cohort hides the 0 too.
 *
 * @param week - The install week.
 * @param dayN - The day N.
 * @param cohort - The week's new players, if any were counted.
 * @param cell - The return cell, if there is one.
 * @returns The row.
 */
function retentionRow(
  week: string,
  dayN: string,
  cohort: WeekCell | undefined,
  cell: WeekCell | undefined
): MetricRow {
  const back = cell ?? { count: 0, sessions: 0, real: cohort?.real ?? 0, debug: cohort?.debug };
  const debug = back.debug === 1 && (cohort === undefined || cohort.debug === 1);
  return {
    day: mondayOf(week),
    installWeek: week,
    dayN,
    cohort: cohort ? shown(cohort.count, { debug, real: cohort.real }) : 0,
    returned: shown(back.count, { debug, real: back.real }),
    sessions: shown(back.sessions, { debug, real: back.real }),
    ...missing("filter"),
    ...debugKey(debug)
  };
}

/**
 * Answers `players.retention` from `metrics_detail`: per install week and day N, `cohort` (the
 * week's `players.new`) and `returned` (its `players.retention` cells of day N). Each player is
 * new once and returns on day N once, so both add up over the days; the under-5 rule reads the
 * players of real versions behind each, unless every cell of the row is of a debug build. A week
 * nobody returned from has a row of 0 for each day N that is counted (`daysWithRow`);
 * `detail.missing` also names the missed days of return after the range (`missedReturns`).
 *
 * @param database - The game database.
 * @param query - A checked query of `players.retention`.
 * @returns The answer.
 * @example
 * await queryRetention(database, { project, metric: "players.retention", range });
 */
export async function queryRetention(
  database: D1Database,
  query: MetricsQuery
): Promise<MetricsAnswer> {
  // The weeks asked for, and the last day one of their players can return on: Sunday + the longest N.
  const weeks = weeksOf(query);
  const lastReturn = addDays(mondayOf(weeks.last), 6 + Math.max(...retentionDays));

  // Read the returns, the cohorts, the days not counted in full and the days of the range at once.
  const where = whereOf(query.filters, ["version", "platform", "country"], 3);
  const sums = (metric: string, dayN: string) =>
    database
      .prepare(
        `SELECT install_week AS week, ${dayN} AS dayN, MIN(day) AS first, MAX(day) AS last,
           SUM(count) AS count, SUM(sessions) AS sessions, ${realSql("SUM")} AS real, ${debugSql()} AS debug
         FROM metrics_detail WHERE metric = '${metric}' AND install_week >= ?1 AND install_week <= ?2${where.sql}
         GROUP BY 1, 2`
      )
      .bind(weeks.first, weeks.last, ...where.values);
  const [returned, cohorts, uncounted, days, through] = await database.batch([
    sums("players.retention", "k1"),
    sums("players.new", "''"),
    database
      .prepare(
        "SELECT day, detail FROM days WHERE day >= ?1 AND day <= ?2 AND detail <> 'full' AND day <= (SELECT MAX(day) FROM days WHERE detail <> 'none') ORDER BY day"
      )
      .bind(mondayOf(weeks.first), lastReturn),
    ...dayStatements(database, query.range)
  ]);
  const known = daysOf(days, through);
  const notFull = rowsOf<DayDetail>(uncounted);

  // Index the cohort of each week and its return cells by day N.
  const cohortOf = new Map(rowsOf<WeekCell>(cohorts).map(cell => [cell.week, cell]));
  const returnsOf = new Map<string, Map<string, WeekCell>>();
  for (const cell of rowsOf<WeekCell>(returned)) {
    const cells = returnsOf.get(cell.week) ?? new Map<string, WeekCell>();
    returnsOf.set(cell.week, cells.set(cell.dayN, cell));
  }

  // Build the rows week by week, each week's days N in order.
  const rows: MetricRow[] = [];
  for (const week of [...new Set([...cohortOf.keys(), ...returnsOf.keys()])].toSorted()) {
    const cohort = cohortOf.get(week);
    const cells = returnsOf.get(week) ?? new Map<string, WeekCell>();
    for (const dayN of daysWithRow(cells, cohort, known.through, notFull)) {
      rows.push(retentionRow(week, dayN, cohort, cells.get(dayN)));
    }
  }

  // Name the missed days: those of the range, then the days of return after it.
  const detail = detailOf(known.days, known.through);
  const missed = [...detail.missing, ...missedReturns(notFull, query.range.to)];

  return {
    metric: query.metric,
    estimated: sampled(known.days),
    detail: { ...detail, missing: missed },
    ignored: [],
    rows
  };
}

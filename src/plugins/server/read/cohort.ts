/**
 * @file `metrics.query` over install weeks (spec 04): `progress.cohort`, the players of a week
 * seen on each step within the days counted, from `funnel_players` (at most the first 28 days
 * after the week began; an estimate when the night counted part of the players); and
 * `players.retention`, `cohort` and `returned` of each install week and day N from
 * `metrics_detail`. The weeks are those of the range's days; a row's `day` is its week's Monday.
 * A `players.retention` row whose every cell (returned and cohort) is of a debug build is shown
 * with `debug: true` (delta P1); any other row is judged by the players of its cells of real
 * versions. `funnel_players` holds no version, so `progress.cohort` keeps the rule for every row.
 */
import { funnelDays } from "../bounds";
import { addDays, dayOf, isoWeek } from "../calendar";
import { rowsOf, whereOf } from "../sql";
import {
  debugKey,
  debugSql,
  missing,
  none,
  type PlayersValue,
  playersOf,
  realSql,
  shown
} from "../suppress";
import { ignoredOf } from "./cells";
import { dayStatements, daysOf, detailOf, sampled } from "./days";
import type { MetricRow, MetricsAnswer, MetricsQuery } from "./types";

/** One stored funnel value. */
type FunnelCell = {
  week: string;
  track: string;
  step: string;
  players: number;
  behind: number;
  estimated: number;
};

/** The last night the funnel was counted, and how. */
type FunnelNight = { day: string; funnel: string };

/**
 * One summed cell of `metrics_detail` by install week (and day N); `debug` is 1 when every cell
 * summed has a debug version, `real` the `sessions` (players) of the cells of real versions.
 */
type WeekCell = {
  week: string;
  dayN: string;
  count: number;
  sessions: number;
  real: number;
  debug: number;
};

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
 * `"allowance"` for a week still open when the last night counted nothing, else the value.
 *
 * @param members - The stored values the row folds.
 * @param night - The last night the funnel was counted.
 * @returns The value.
 */
function funnelPlayers(
  members: readonly FunnelCell[],
  night: FunnelNight | undefined
): PlayersValue {
  const [only] = members;
  if (!only || members.length > 1) return missing("filter");
  const open = night && mondayOf(only.week) >= addDays(night.day, -funnelDays);
  if (open && night.funnel === "allowance") return missing("allowance");
  return playersOf(only.players, only.behind);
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
 * Answers `progress.cohort` from `funnel_players`, in one `batch()`.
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
        "SELECT week, track, step, players, behind, estimated FROM funnel_players WHERE week >= ?1 AND week <= ?2 ORDER BY week, track, step"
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
 * Answers `players.retention` from `metrics_detail`: per install week and day N, `cohort` (the
 * week's `players.new`) and `returned` (its `players.retention` cells of day N). Each player is
 * new once and returns on day N once, so both add up over the days; the under-5 rule reads the
 * players of real versions behind each, unless every cell of the row is of a debug build.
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
  const weeks = weeksOf(query);
  const where = whereOf(query.filters, ["version", "platform", "country"], 3);
  const sums = (metric: string, dayN: string) =>
    database
      .prepare(
        `SELECT install_week AS week, ${dayN} AS dayN, SUM(count) AS count, SUM(sessions) AS sessions,
           ${realSql("SUM")} AS real, ${debugSql()} AS debug
         FROM metrics_detail WHERE metric = '${metric}' AND install_week >= ?1 AND install_week <= ?2${where.sql}
         GROUP BY 1, 2 ORDER BY 1, CAST(dayN AS INTEGER)`
      )
      .bind(weeks.first, weeks.last, ...where.values);
  const [returned, cohorts, days, through] = await database.batch([
    sums("players.retention", "k1"),
    sums("players.new", "''"),
    ...dayStatements(database, query.range)
  ]);
  const cohortOf = new Map(rowsOf<WeekCell>(cohorts).map(cell => [cell.week, cell]));
  const rows = rowsOf<WeekCell>(returned).map(cell => {
    const cohort = cohortOf.get(cell.week);
    const debug = cell.debug === 1 && (cohort === undefined || cohort.debug === 1);
    return {
      day: mondayOf(cell.week),
      installWeek: cell.week,
      dayN: cell.dayN,
      cohort: cohort ? shown(cohort.count, { debug, real: cohort.real }) : 0,
      returned: shown(cell.count, { debug, real: cell.real }),
      sessions: shown(cell.sessions, { debug, real: cell.real }),
      ...missing("filter"),
      ...debugKey(debug)
    };
  });
  const known = daysOf(days, through);
  return {
    metric: query.metric,
    estimated: sampled(known.days),
    detail: detailOf(known.days, known.through),
    ignored: [],
    rows
  };
}

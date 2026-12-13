/**
 * @file One step of the sweep (delta spec A3): one read batch (the cursor, today's allowances and
 * what the state needs), one work batch whose every changing statement carries the cursor gate and
 * whose last statement is the compare-and-set of the cursor, then one upsert of `deletes.rows` and
 * `deletes.read`. The state machine: idle, begin, listing, walking (50 000 packet ids a step),
 * ending (50 ids a slice). A walker whose view is stale changes nothing and stops.
 */
import { deleteRowsName, overdueDays, playerDaysKept, readName } from "../bounds";
import { addDays, dayOf } from "../calendar";
import { calendarDrops } from "../player-calendar";
import { rowsOf } from "../sql";
import { dropForgotten, playerCallIds } from "../store";
import type { ProjectRow } from "../types";
import { type Cursor, cursorOf, cursorText, idleCursor } from "./cursor";
import { cursorGate, keptDays, tenthOf } from "./sql";

/**
 * Ids of one ending slice (delta spec A3), bound into its statements.
 *
 * @example
 * "SELECT player FROM forget WHERE pass = 1 ORDER BY player LIMIT " + (sliceIds + 1);
 */
export const sliceIds = 50;

/**
 * How long after the last pass a pass of only put-back ids may begin, in ms (N48, proposed: the
 * cadence of the hourly run).
 *
 * @example
 * const due = now - cursor.ended >= putBackMs;
 */
export const putBackMs = 3_600_000;

/**
 * D1 calls one step makes at most: the read, the work batch and the counters.
 *
 * @example
 * if (calls + stepCallsAtMost > subrequests) stop();
 */
export const stepCallsAtMost = 3;

/** D1 calls of a step that lost the compare-and-set: the read and the work batch, no counters. */
const lostStepCalls = 2;

/** Rows the counter upsert of a step writes: one for `deletes.rows` and one for `deletes.read`. */
const counterRows = 2;

/**
 * What one step did.
 *
 * @example
 * const outcome: StepOutcome = { kind: "work", calls: 3, written: 9, read: 120, deleted: 6, packets: 4 };
 */
export type StepOutcome = {
  /**
   * `work`: it changed the state; `idle`: nothing to do; `lost`: another walker changed the cursor
   * first; `allowance`: a day's allowance is used up.
   */
  kind: "work" | "idle" | "lost" | "allowance";
  /** D1 calls made. */
  calls: number;
  /** Rows written, the counters included. */
  written: number;
  /** Rows read. */
  read: number;
  /** Rows deleted or emptied. */
  deleted: number;
  /** Packets deleted or emptied. */
  packets: number;
};

/** What the read of a step gives. */
type Head = {
  cursor: string | null;
  rows: number;
  read: number;
  old: number;
  fresh: number;
  back: number;
  next: number | null;
  top: number | null;
  listed: string | null;
  listedFirst: number | null;
};

/** A day of the listing. */
type Listed = { day: string; first: number };

/** What a statement of the work batch removes, for the counts. */
type Kind = "packets" | "rows" | "none";

/** The work batch of a step, and the cursor it ends on. */
type Work = { statements: { kind: Kind; statement: D1PreparedStatement }[]; next: Cursor };

/** The state of the stored cursor, `idle` without the row. */
const stateSql =
  "COALESCE(json_extract((SELECT value FROM cursors WHERE name = 'forget'), '$.state'), 'idle')";

/**
 * The read of a step, in one batch: the cursor and today's counters, whether a pass is due (idle
 * only), the end of the cursor's day and the next listed day, the slice (ending only) and the days
 * of the pass (listing only). A part that the state does not need reads nothing.
 *
 * @param database - The game database.
 * @param today - Server UTC day.
 * @param tenth - The rows of a day's delete work.
 * @returns The three statements.
 */
function readStatements(database: D1Database, today: string, tenth: number): D1PreparedStatement[] {
  const rows = `COALESCE((SELECT value FROM counters WHERE day = ?1 AND name = '${deleteRowsName}'), 0)`;
  const idle = `COALESCE(json_extract(c.value, '$.state'), 'idle') = 'idle'`;
  const nextListed =
    "(SELECT value FROM json_each(c.value, '$.days') WHERE value > json_extract(c.value, '$.day') ORDER BY value LIMIT 1)";
  const kept = keptDays(today);
  // The state sits in the bound of each day range, not in a separate term: out of `listing` the
  // range is empty and `days` is not scanned (measured: the separate term scanned it every idle
  // step).
  return [
    database
      .prepare(
        `SELECT c.value AS cursor, ${rows} AS rows,
           COALESCE((SELECT value FROM counters WHERE day = ?1 AND name = '${readName}'), 0) AS read,
           CASE WHEN ${rows} >= ?3 THEN EXISTS (SELECT 1 FROM forget WHERE day <= ?2) ELSE 0 END AS old,
           CASE WHEN ${idle} THEN EXISTS (SELECT 1 FROM forget WHERE pass = 0) ELSE 0 END AS fresh,
           CASE WHEN ${idle} THEN EXISTS (SELECT 1 FROM forget WHERE pass = 2) ELSE 0 END AS back,
           (SELECT first_id FROM days WHERE day > json_extract(c.value, '$.day') ORDER BY day LIMIT 1) AS next,
           (SELECT MAX(id) FROM packets) AS top,
           ${nextListed} AS listed,
           (SELECT first_id FROM days WHERE day = ${nextListed}) AS listedFirst
         FROM (SELECT (SELECT value FROM cursors WHERE name = 'forget') AS value) c`
      )
      .bind(today, addDays(today, -overdueDays), tenth),
    database
      .prepare(
        `SELECT player FROM forget WHERE ${stateSql} = 'ending' AND pass = 1 ORDER BY player LIMIT ?`
      )
      .bind(sliceIds + 1),
    database
      .prepare(
        `SELECT d.day AS day, d.first_id AS first FROM days d
         WHERE d.day >= ?1 AND d.day <= CASE WHEN ${stateSql} = 'listing' THEN ?2 ELSE '' END
           AND EXISTS (SELECT 1 FROM player_days p WHERE p.day = d.day AND p.player IN (SELECT player FROM forget WHERE pass = 1))
         UNION ALL
         SELECT d.day, d.first_id FROM days d
         WHERE d.day < CASE WHEN ${stateSql} = 'listing' THEN ?1 ELSE '' END
           AND d.day >= CASE WHEN ${stateSql} = 'listing' THEN (SELECT MAX(day) FROM days WHERE first_id <= (SELECT MIN(id) FROM packets)) ELSE '~' END
         ORDER BY 1`
      )
      .bind(kept[0], kept.at(-1))
  ];
}

/**
 * The compare-and-set of the cursor: the last statement of every work batch.
 *
 * @param database - The game database.
 * @param next - The cursor to write.
 * @param was - The text the step read.
 * @returns The statement; `meta.changes` 1 when the step won.
 */
function casStatement(database: D1Database, next: Cursor, was: string): D1PreparedStatement {
  return database
    .prepare("UPDATE cursors SET value = ? WHERE name = 'forget' AND value = ?")
    .bind(cursorText(next), was);
}

/**
 * Begin: the cursor row made if absent, the ids of the pass fixed (`pass` 0 and 2 to 1), the
 * cursor to `listing`. A request taken later stays `0` for the next pass.
 *
 * @param database - The game database.
 * @param cursor - The cursor read.
 * @param was - Its text.
 * @returns The work.
 */
function beginWork(database: D1Database, cursor: Cursor, was: string): Work {
  const next: Cursor = { ...idleCursor, n: cursor.n + 1, state: "listing", ended: cursor.ended };
  return {
    statements: [
      {
        kind: "none",
        statement: database
          .prepare("INSERT OR IGNORE INTO cursors (name, value) VALUES ('forget', ?)")
          .bind(cursorText(idleCursor))
      },
      {
        kind: "none",
        statement: database
          .prepare(`UPDATE forget SET pass = 1 WHERE pass IN (0, 2) AND ${cursorGate}`)
          .bind(was)
      }
    ],
    next
  };
}

/**
 * Listing: the days the pass walks, read after its ids were fixed; the cursor to `walking` on the
 * first of them, or straight to `ending` with none.
 *
 * @param cursor - The cursor read.
 * @param listed - The days and their first ids, ascending.
 * @returns The work.
 */
function listingWork(cursor: Cursor, listed: readonly Listed[]): Work {
  const first = listed[0];
  const next: Cursor = first
    ? {
        ...cursor,
        state: "walking",
        days: listed.map(day => day.day),
        day: first.day,
        reached: first.first
      }
    : { ...cursor, state: "ending", days: [], day: "", reached: 0 };
  return { statements: [], next };
}

/**
 * The `player_days` rows of the pass on a closed day, deleted once its packets are walked.
 *
 * @param database - The game database.
 * @param day - The cursor's day.
 * @param was - The cursor's text.
 * @returns The statement.
 */
function closeDayStatement(database: D1Database, day: string, was: string): D1PreparedStatement {
  return database
    .prepare(
      `DELETE FROM player_days WHERE day = ? AND player IN (SELECT player FROM forget WHERE pass = 1) AND ${cursorGate}`
    )
    .bind(day, was);
}

/**
 * The cursor after a walking step: on the same day while the range is not done, then on the next
 * listed day, then to `ending` when no listed day is left.
 *
 * @param cursor - The cursor read.
 * @param head - The read.
 * @param range - Where the step reached (`to`) and whether it reached the end of the day (`done`).
 * @param range.to - The id the step walked up to.
 * @param range.done - Whether the step reached the end of the day.
 * @returns The cursor to write.
 */
function nextCursorAfter(cursor: Cursor, head: Head, range: { to: number; done: boolean }): Cursor {
  if (!range.done) return { ...cursor, reached: range.to };

  if (head.listed !== null && head.listedFirst !== null) {
    return { ...cursor, day: head.listed, reached: head.listedFirst };
  }

  const last =
    head.next === null ? { day: cursor.day, reached: range.to } : { day: "", reached: 0 };
  return { ...cursor, state: "ending", ...last };
}

/**
 * Walking: the next range of the cursor's day, at most `playerCallIds` ids from `reached`, inside
 * the day's ids (to the next day's first id, or past the newest packet for the open day). When the
 * range reaches the end of a closed day, that day's `player_days` rows of the pass go too.
 *
 * @param database - The game database.
 * @param cursor - The cursor read.
 * @param head - The read.
 * @param was - The cursor's text.
 * @returns The work.
 */
function walkingWork(database: D1Database, cursor: Cursor, head: Head, was: string): Work {
  // The range of this step, inside the cursor's day.
  const closed = head.next !== null;
  const end = head.next ?? (head.top ?? cursor.reached - 1) + 1;
  const to = Math.max(cursor.reached, Math.min(cursor.reached + playerCallIds, end));
  const done = to >= end;

  // The statements it runs: the packets of the range, then the day's player rows once it is done.
  const statements: Work["statements"] = [];
  if (to > cursor.reached) {
    const { empty, drop } = dropForgotten(
      database,
      { from: cursor.reached, to },
      { sql: cursorGate, was }
    );
    statements.push({ kind: "packets", statement: empty }, { kind: "packets", statement: drop });
  }
  if (closed && done) {
    statements.push({ kind: "rows", statement: closeDayStatement(database, cursor.day, was) });
  }

  // Where the cursor goes next.
  return { statements, next: nextCursorAfter(cursor, head, { to, done }) };
}

/**
 * The statements of an ending slice past its packets: quarantine, issue pairs, players, the
 * slice's `player_calendar` rows (`calendarDrops`: the 33 days by the key, then every older day),
 * the put-back of an id with work left, `player_days` past their term, then the `forget` rows.
 *
 * @param database - The game database.
 * @param ids - The slice.
 * @param today - Server UTC day.
 * @param was - The cursor's text.
 * @returns The statements.
 */
function sliceStatements(
  database: D1Database,
  ids: readonly string[],
  today: string,
  was: string
): Work["statements"] {
  const list = ids.map(() => "?").join(", ");
  const kept = keptDays(today);
  const statement = (sql: string, ...values: (string | number)[]) =>
    database.prepare(`${sql} AND ${cursorGate}`).bind(...values, was);
  return [
    {
      kind: "rows",
      statement: statement(
        `DELETE FROM quarantine WHERE (${ids.map(() => "instr(body, ?) > 0").join(" OR ")})`,
        ...ids
      )
    },
    {
      kind: "rows",
      statement: statement(`DELETE FROM issue_players WHERE player IN (${list})`, ...ids)
    },
    { kind: "rows", statement: statement(`DELETE FROM players WHERE player IN (${list})`, ...ids) },
    ...calendarDrops(ids, today).map(drop => ({
      kind: "rows" as const,
      statement: statement(drop.sql, ...drop.values)
    })),
    {
      kind: "none",
      statement: statement(
        `UPDATE forget SET pass = 2 WHERE pass = 1 AND player IN (${list}) AND EXISTS (SELECT 1 FROM player_days WHERE day IN (${kept.map(() => "?").join(", ")}) AND player = forget.player)`,
        ...ids,
        ...kept
      )
    },
    {
      kind: "rows",
      statement: statement(
        `DELETE FROM player_days WHERE day < ? AND player IN (${list})`,
        addDays(today, 1 - playerDaysKept),
        ...ids
      )
    },
    {
      kind: "rows",
      statement: statement(`DELETE FROM forget WHERE pass = 1 AND player IN (${list})`, ...ids)
    }
  ];
}

/**
 * Whether the last walked day, open or closed, holds more than `playerCallIds` ids after `reached`,
 * which sends an ending cursor back to walking. A cursor with no last day never does.
 *
 * @param head - The read.
 * @param cursor - The cursor read.
 * @returns True when the span is too long for the ending step.
 */
function needsRewalk(head: Head, cursor: Cursor): boolean {
  if (cursor.day === "") return false;

  const end = head.next ?? (head.top ?? 0) + 1;
  return end - cursor.reached > playerCallIds;
}

/**
 * The statements of the last walked day for an ending slice: its packets from `reached` (no upper
 * bound without a later day) and its `player_days` rows of the slice.
 *
 * @param database - The game database.
 * @param position - Where the cursor stands.
 * @param position.cursor - The cursor read.
 * @param position.head - The read.
 * @param ids - The slice.
 * @param was - The cursor's text.
 * @returns The statements.
 */
function openDayStatements(
  database: D1Database,
  position: { cursor: Cursor; head: Head },
  ids: readonly string[],
  was: string
): Work["statements"] {
  const { cursor, head } = position;
  const range =
    head.next === null ? { from: cursor.reached } : { from: cursor.reached, to: head.next };
  const { empty, drop } = dropForgotten(database, range, { sql: cursorGate, was }, ids);
  return [
    { kind: "packets", statement: empty },
    { kind: "packets", statement: drop },
    {
      kind: "rows",
      statement: database
        .prepare(
          `DELETE FROM player_days WHERE day = ? AND player IN (${ids.map(() => "?").join(", ")}) AND ${cursorGate}`
        )
        .bind(cursor.day, ...ids, was)
    }
  ];
}

/**
 * Ending: one slice of at most `sliceIds` ids of the pass. With a last walked day that was open,
 * first the span check (more than `playerCallIds` ids after `reached` sends the cursor back to
 * walking), then that day's packets of the slice from `reached` (no upper bound without a later
 * day) with its `player_days` rows, in one transaction. With no id left the cursor goes idle and
 * writes `ended`.
 *
 * @param database - The game database.
 * @param input - The cursor, the read, the slice, the day and the time.
 * @param input.cursor - The cursor read.
 * @param input.head - The read.
 * @param input.slice - Up to `sliceIds + 1` ids of the pass.
 * @param input.today - Server UTC day.
 * @param input.now - Server time, ms.
 * @param was - The cursor's text.
 * @returns The work.
 */
function endingWork(
  database: D1Database,
  input: { cursor: Cursor; head: Head; slice: readonly string[]; today: string; now: number },
  was: string
): Work {
  const { cursor, head, slice, today, now } = input;

  // No id left: the pass is over, the cursor goes idle.
  const idle: Cursor = { ...idleCursor, n: cursor.n, ended: now };
  if (slice.length === 0) return { statements: [], next: idle };

  // This slice, and the cursor after it.
  const ids = slice.slice(0, sliceIds);
  const next = slice.length > sliceIds ? { ...cursor, slice: cursor.slice + 1 } : idle;

  // A last day grown past one step goes back to walking.
  if (needsRewalk(head, cursor)) return { statements: [], next: { ...cursor, state: "walking" } };

  // The last walked day's packets of the slice, then the slice's own statements.
  const dayStatements =
    cursor.day === "" ? [] : openDayStatements(database, { cursor, head }, ids, was);
  return { statements: [...dayStatements, ...sliceStatements(database, ids, today, was)], next };
}

/**
 * The upsert of the day's `deletes.rows` (the batch's rows plus its own two) and `deletes.read`.
 *
 * @param database - The game database.
 * @param today - Server UTC day.
 * @param written - Rows the work batch wrote.
 * @param read - Rows the step read.
 * @returns The statement.
 */
function countStatement(
  database: D1Database,
  today: string,
  written: number,
  read: number
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO counters (day, name, value) VALUES (?1, '${deleteRowsName}', ?2), (?1, '${readName}', ?3) ON CONFLICT (day, name) DO UPDATE SET value = value + excluded.value`
    )
    .bind(today, written + counterRows, read);
}

/**
 * The work of the state read, or `undefined` for an idle cursor with no pass due.
 *
 * @param database - The game database.
 * @param input - What the read gave.
 * @param input.cursor - The cursor read.
 * @param input.head - The read.
 * @param input.slice - The slice (ending).
 * @param input.listed - The days (listing).
 * @param input.today - Server UTC day.
 * @param input.now - Server time, ms.
 * @param was - The cursor's text.
 * @returns The work.
 */
function workOf(
  database: D1Database,
  input: {
    cursor: Cursor;
    head: Head;
    slice: readonly string[];
    listed: readonly Listed[];
    today: string;
    now: number;
  },
  was: string
): Work | undefined {
  const { cursor, head } = input;
  switch (cursor.state) {
    case "listing": {
      return listingWork(cursor, input.listed);
    }
    case "walking": {
      return walkingWork(database, cursor, head, was);
    }
    case "ending": {
      return endingWork(database, input, was);
    }
    default: {
      const due = head.fresh === 1 || (head.back === 1 && input.now - cursor.ended >= putBackMs);
      return due ? beginWork(database, cursor, was) : undefined;
    }
  }
}

/**
 * Whether a day's allowance stops the step: `deletes.read` at the project's limit, or `deletes.rows`
 * at a tenth of the budget while no request is 7 days old.
 *
 * @param head - The read.
 * @param row - The project row.
 * @param tenth - The rows of a day's delete work.
 * @returns True when the step does nothing today.
 */
function isOverAllowance(head: Head, row: ProjectRow, tenth: number): boolean {
  const readUsedUp = head.read >= row.limits.forgetRead;
  const rowsUsedUp = head.rows >= tenth && head.old !== 1;
  return readUsedUp || rowsUsedUp;
}

/**
 * The rows a won work batch deleted, and the packets among them.
 *
 * @param work - The work batch.
 * @param results - Its results, in order.
 * @returns The rows deleted and the packets.
 */
function deletedBy(work: Work, results: readonly D1Result[]): { deleted: number; packets: number } {
  let deleted = 0;
  let packets = 0;
  for (const [index, step] of work.statements.entries()) {
    const changes = results[index]?.meta.changes ?? 0;
    if (step.kind !== "none") deleted += changes;
    if (step.kind === "packets") packets += changes;
  }
  return { deleted, packets };
}

/**
 * `forgetStep`: one step of a game's sweep, by the state it reads. Nothing past a day's allowance:
 * `deletes.read` at `limits.forgetRead`, or `deletes.rows` at a tenth of the budget while no request
 * is 7 days old (E); a step by hand passes both and still adds to them. Throws what D1 throws; the
 * caller ends the game's work then.
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param now - Server time, ms.
 * @param byHand - An admin's run: past the day's allowances.
 * @returns What the step did.
 */
export async function forgetStep(
  database: D1Database,
  row: ProjectRow,
  now: number,
  byHand = false
): Promise<StepOutcome> {
  // Read the cursor, today's counters and what the state needs, in one batch.
  const today = dayOf(now);
  const tenth = tenthOf(row.budget);
  const reads = await database.batch(readStatements(database, today, tenth));
  const read = reads.reduce((sum, result) => sum + result.meta.rows_read, 0);
  const quiet = { calls: 1, written: 0, read, deleted: 0, packets: 0 };
  const [head] = rowsOf<Head>(reads[0]);
  if (!head) return { kind: "idle", ...quiet };

  // Decide the work of the state read; stop when there is none or the day's allowance is used up.
  const was = head.cursor ?? cursorText(idleCursor);
  const input = {
    cursor: cursorOf(head.cursor),
    head,
    slice: rowsOf<{ player: string }>(reads[1]).map(found => found.player),
    listed: rowsOf<Listed>(reads[2]),
    today,
    now
  };
  const work = workOf(database, input, was);
  if (!work) return { kind: "idle", ...quiet };
  if (!byHand && isOverAllowance(head, row, tenth)) return { kind: "allowance", ...quiet };

  // Write the work batch, ending on the compare-and-set of the cursor.
  const statements = work.statements.map(step => step.statement);
  const results = await database.batch([...statements, casStatement(database, work.next, was)]);
  const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
  const batchRead = results.reduce((sum, result) => sum + result.meta.rows_read, 0);

  // Stop when another walker changed the cursor first. A won step always writes the cursor row, so
  // `written` is at least 1 here.
  if ((results.at(-1)?.meta.changes ?? 0) === 0) {
    return { kind: "lost", ...quiet, calls: lostStepCalls, read: read + batchRead };
  }

  // Count the step against the day's allowances and tally what it did.
  await countStatement(database, today, written, read + batchRead).run();
  return {
    kind: "work",
    calls: stepCallsAtMost,
    written: written + counterRows,
    read: read + batchRead,
    ...deletedBy(work, results)
  };
}

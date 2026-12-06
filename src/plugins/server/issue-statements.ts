/**
 * @file The statements of the issue tables (spec 02 "issues", spec 04 "Players per issue"): what
 * the hourly batch adds for the packets of its window, and what attaching a raw fingerprint to its
 * issue writes. Every count is SQL; a statement that changes nothing writes no row. Shared by the
 * hourly batch of the rollup module and the attachments of the issues module.
 */
import { issuePlayersCap } from "./bounds";
import { type Gate, gateOf } from "./sql";
import type { PacketWindow } from "./types";

/**
 * What attaching one raw fingerprint writes: its issue's grouping key and the issue's top frame.
 *
 * @example
 * const attach: Attachment = { raw: "9f2c…", key: "41aa…", frame: "board.ts:88", file: "src/board.ts", line: 88, mapped: true };
 */
export type Attachment = {
  /** The raw fingerprint. */
  raw: string;
  /** The grouping key, `issues.fingerprint`. */
  key: string;
  /** The top frame in our code, or the first raw frame when unmapped. */
  frame: string;
  /** Source file after the map; not written (`NULL`) unless `mapped`. */
  file: string;
  /** Source line after the map; not written (`NULL`) unless `mapped`. */
  line: number;
  /** A source map grouped it. */
  mapped: boolean;
};

/** The error entries of the window's packets with the issue of their raw fingerprint (`?1`, `?2`). */
const attachedHits = `FROM packets p, json_each(p.errors) e JOIN issue_raw r ON r.raw = e.value ->> 'raw'
  WHERE p.id > ?1 AND p.id <= ?2 AND r.issue IS NOT NULL`;

/** The distinct raw fingerprints of the window `?1 < id <= ?2`, as the table `touched`. */
const windowRaws = `touched AS (SELECT DISTINCT e.value ->> 'raw' AS raw
  FROM packets p, json_each(p.errors) e WHERE p.id > ?1 AND p.id <= ?2)`;

/** The raw fingerprints of the JSON list `?1`, as the table `touched`. */
const listedRaws = "touched AS (SELECT value AS raw FROM json_each(?1))";

/**
 * The window's hits on issues already attached: sessions and the last day add up; a higher build
 * than any seen before moves `last_version`, and turns a `fixed` issue `returned`. Gated on the
 * watermark the run read.
 *
 * @param database - The game database.
 * @param window - The packet ids.
 * @param gate - The watermark the run read.
 * @returns The statement.
 */
function seenStatement(
  database: D1Database,
  window: PacketWindow,
  gate: Gate
): D1PreparedStatement {
  const gated = gateOf(gate, 3);
  return database
    .prepare(
      `WITH hits AS (SELECT r.issue AS issue, p.id AS id, p.day AS day, p.build AS build, p.version AS version ${attachedHits}),
       w AS (SELECT issue, COUNT(DISTINCT id) AS sessions, MAX(day) AS day FROM hits GROUP BY issue),
       v AS (SELECT issue, MAX(build) AS build, version FROM hits GROUP BY issue)
       UPDATE issues SET sessions = issues.sessions + w.sessions, last_day = MAX(issues.last_day, w.day),
         last_version = CASE WHEN v.build > issues.last_build THEN v.version ELSE issues.last_version END,
         status = CASE WHEN issues.status = 'fixed' AND v.build > issues.last_build THEN 'returned' ELSE issues.status END,
         last_build = MAX(issues.last_build, v.build)
       FROM w JOIN v ON v.issue = w.issue WHERE issues.issue = w.issue AND ${gated.sql}`
    )
    .bind(window.after, window.through, ...gated.values);
}

/**
 * The `issue_days` cells of a window's hits on attached raw fingerprints, added to what a cell
 * holds: one count per packet by day, version, platform, phone and screen.
 *
 * @param database - The game database.
 * @param window - The packet ids.
 * @param gate - The watermark the run read.
 * @returns The statement.
 */
function daysStatement(
  database: D1Database,
  window: PacketWindow,
  gate: Gate
): D1PreparedStatement {
  const gated = gateOf(gate, 3);
  return database
    .prepare(
      `INSERT INTO issue_days (issue, day, version, platform, device, screen, count)
       SELECT r.issue, p.day, p.version, p.platform, COALESCE(p.device, ''), COALESCE(e.value ->> 'screen', ''), COUNT(DISTINCT p.id)
       ${attachedHits} AND ${gated.sql}
       GROUP BY 1, 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET count = issue_days.count + excluded.count`
    )
    .bind(window.after, window.through, ...gated.values);
}

/**
 * The `issue_days` cells of the window's hits on the raw fingerprints this batch attaches, for
 * the issues of their grouping keys. It sits before the statements that link the raw fingerprints
 * and counts only the ones still unattached when it runs, so a second batch over the same
 * fingerprints (another run attached them first) adds nothing.
 *
 * @param database - The game database.
 * @param window - The packet ids.
 * @param attachments - The raw fingerprints and their grouping keys.
 * @returns The statement.
 */
function attachedDays(
  database: D1Database,
  window: PacketWindow,
  attachments: readonly Attachment[]
): D1PreparedStatement {
  const keys = attachments.map(({ raw, key }) => ({ raw, key }));
  return database
    .prepare(
      `INSERT INTO issue_days (issue, day, version, platform, device, screen, count)
       SELECT i.issue, p.day, p.version, p.platform, COALESCE(p.device, ''), COALESCE(e.value ->> 'screen', ''), COUNT(DISTINCT p.id)
       FROM packets p, json_each(p.errors) e JOIN issue_raw r ON r.raw = e.value ->> 'raw'
       JOIN json_each(?3) k ON k.value ->> 'raw' = r.raw JOIN issues i ON i.fingerprint = k.value ->> 'key'
       WHERE p.id > ?1 AND p.id <= ?2 AND r.issue IS NULL
       GROUP BY 1, 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET count = issue_days.count + excluded.count`
    )
    .bind(window.after, window.through, JSON.stringify(keys));
}

/**
 * The upsert of `issue_raw` from the window: a new raw fingerprint gets its first packet's build,
 * platform, type, message, frames and record index; a known one adds its sessions and moves its
 * last day. Gated on the watermark the run read.
 *
 * @param database - The game database.
 * @param window - The packet ids.
 * @param gate - The watermark the run read.
 * @returns The statement.
 */
function rawStatement(database: D1Database, window: PacketWindow, gate: Gate): D1PreparedStatement {
  const gated = gateOf(gate, 3);
  return database
    .prepare(
      `WITH g AS (SELECT e.value ->> 'raw' AS raw, MIN(p.id) AS first, COUNT(DISTINCT p.id) AS sessions,
         MIN(p.day) AS first_day, MAX(p.day) AS last_day
         FROM packets p, json_each(p.errors) e WHERE p.id > ?1 AND p.id <= ?2 GROUP BY 1)
       INSERT INTO issue_raw (raw, build, platform, type, message, frames, sessions, first_day, last_day, sample_packet, sample_index)
       SELECT g.raw, p.build, p.platform, e.value ->> 'type', e.value ->> 'message', e.value ->> 'frames',
         g.sessions, g.first_day, g.last_day, g.first, e.value ->> 'index'
       FROM g JOIN packets p ON p.id = g.first, json_each(p.errors) e WHERE e.value ->> 'raw' = g.raw AND ${gated.sql}
       GROUP BY g.raw
       ON CONFLICT (raw) DO UPDATE SET sessions = issue_raw.sessions + excluded.sessions,
         last_day = MAX(issue_raw.last_day, excluded.last_day)`
    )
    .bind(window.after, window.through, ...gated.values);
}

/**
 * `issue_raw.players` of the touched raw fingerprints: the count of their pairs (spec 04). The cap
 * at ingest reads this value.
 *
 * @param database - The game database.
 * @param touched - The `touched` table.
 * @returns The statement; bind the values of `touched`.
 */
function rawPlayersStatement(database: D1Database, touched: string): D1PreparedStatement {
  return database.prepare(
    `WITH ${touched}
     UPDATE issue_raw SET players = c.n
     FROM (SELECT ip.raw AS raw, COUNT(*) AS n FROM touched JOIN issue_players ip ON ip.raw = touched.raw GROUP BY ip.raw) AS c
     WHERE issue_raw.raw = c.raw AND issue_raw.players <> c.n`
  );
}

/**
 * `issues.players` of the issues of the touched raw fingerprints: the distinct players over the
 * pairs of all the issue's raw fingerprints, read with a limit of `issuePlayersCap` so the read is
 * bounded (spec 04).
 *
 * @param database - The game database.
 * @param touched - The `touched` table; its values are bound first, the cap after them.
 * @param capAt - The parameter number of the cap.
 * @returns The statement; bind the values of `touched`, then the cap.
 */
function issuePlayersStatement(
  database: D1Database,
  touched: string,
  capAt: number
): D1PreparedStatement {
  return database.prepare(
    `WITH ${touched}, t AS (SELECT DISTINCT r.issue AS issue FROM touched JOIN issue_raw r ON r.raw = touched.raw WHERE r.issue IS NOT NULL)
     UPDATE issues SET players = c.n
     FROM (SELECT t.issue AS issue, (SELECT COUNT(*) FROM (SELECT DISTINCT ip.player FROM issue_raw r
       JOIN issue_players ip ON ip.raw = r.raw WHERE r.issue = t.issue LIMIT ?${capAt})) AS n FROM t) AS c
     WHERE issues.issue = c.issue AND issues.players <> c.n`
  );
}

/**
 * The issue statements of one hourly batch, in order: the hits on attached issues, their
 * `issue_days`, the `issue_raw` upsert, then the player counts of the touched raw fingerprints
 * and their issues. The three that add are gated on the watermark the run read; the two counts
 * are recounted whole.
 *
 * @param database - The game database.
 * @param window - The packet ids of the batch.
 * @param gate - The watermark the run read.
 * @returns The statements.
 * @example
 * database.batch([...metricStatements, ...counting(database, issueStatements(database, window, { name: "hourly", was: 41_200 })), watermark]);
 */
export function issueStatements(
  database: D1Database,
  window: PacketWindow,
  gate: Gate
): D1PreparedStatement[] {
  return [
    seenStatement(database, window, gate),
    daysStatement(database, window, gate),
    rawStatement(database, window, gate),
    rawPlayersStatement(database, windowRaws).bind(window.after, window.through),
    issuePlayersStatement(database, windowRaws, 3).bind(
      window.after,
      window.through,
      issuePlayersCap
    )
  ];
}

/**
 * The statements that make or update the issue of one raw fingerprint's grouping key: a new issue
 * takes the raw's type, message, days, build and sample; an issue that exists adds the raw's
 * sessions and days, and a `fixed` one seen in a higher build becomes `returned`. Both run only
 * while the raw fingerprint is unattached.
 *
 * @param database - The game database.
 * @param attach - The raw fingerprint and its issue.
 * @returns The two statements.
 */
function issueStatementsOf(database: D1Database, attach: Attachment): D1PreparedStatement[] {
  const version = "COALESCE((SELECT version FROM packets WHERE id = r.sample_packet), '')";
  return [
    database
      .prepare(
        `INSERT INTO issues (fingerprint, type, message, frame, file, line, mapped, first_day, last_day, first_version, last_version, last_build, sessions, status, sample_packet, sample_index, players)
         SELECT ?1, r.type, r.message, ?3, CASE WHEN ?6 THEN ?4 END, CASE WHEN ?6 THEN ?5 END, ?6, r.first_day, r.last_day, ${version}, ${version}, r.build, 0, 'new', r.sample_packet, r.sample_index, 0
         FROM issue_raw r WHERE r.raw = ?2 AND r.issue IS NULL
         ON CONFLICT (fingerprint) DO NOTHING`
      )
      .bind(attach.key, attach.raw, attach.frame, attach.file, attach.line, attach.mapped ? 1 : 0),
    database
      .prepare(
        `UPDATE issues SET sessions = issues.sessions + r.sessions,
           first_day = MIN(issues.first_day, r.first_day), last_day = MAX(issues.last_day, r.last_day),
           last_version = CASE WHEN r.build > issues.last_build THEN ${version} ELSE issues.last_version END,
           status = CASE WHEN issues.status = 'fixed' AND r.build > issues.last_build THEN 'returned' ELSE issues.status END,
           last_build = MAX(issues.last_build, r.build)
         FROM issue_raw r WHERE r.raw = ?2 AND r.issue IS NULL AND issues.fingerprint = ?1`
      )
      .bind(attach.key, attach.raw)
  ];
}

/**
 * The statement that links one raw fingerprint to the issue of its grouping key, while it is
 * unattached.
 *
 * @param database - The game database.
 * @param attach - The raw fingerprint and its issue.
 * @returns The statement.
 */
function linkStatement(database: D1Database, attach: Attachment): D1PreparedStatement {
  return database
    .prepare(
      "UPDATE issue_raw SET issue = (SELECT issue FROM issues WHERE fingerprint = ?1) WHERE raw = ?2 AND issue IS NULL"
    )
    .bind(attach.key, attach.raw);
}

/**
 * The statements of one resolve, in order: each raw fingerprint's issue made or updated, the
 * `issue_days` of the window's packets of those raw fingerprints (the hourly batch skipped them
 * while they had no issue), each raw fingerprint linked to its issue, then the player count of
 * their issues. Every statement that adds runs only while its raw fingerprint is unattached, and
 * the days come before the links, so a second resolve over the same raw fingerprints writes
 * nothing.
 *
 * @param database - The game database.
 * @param attachments - The raw fingerprints and their grouping keys.
 * @param window - The packet ids of the hourly batch.
 * @returns The statements.
 * @example
 * database.batch(attachStatements(database, [{ raw, key, frame: "board.ts:88", file: "src/board.ts", line: 88, mapped: true }], { after: 41_200, through: 42_400 }));
 */
export function attachStatements(
  database: D1Database,
  attachments: readonly Attachment[],
  window: PacketWindow
): D1PreparedStatement[] {
  const raws = attachments.map(attach => attach.raw);
  return [
    ...attachments.flatMap(attach => issueStatementsOf(database, attach)),
    attachedDays(database, window, attachments),
    ...attachments.map(attach => linkStatement(database, attach)),
    issuePlayersStatement(database, listedRaws, 2).bind(JSON.stringify(raws), issuePlayersCap)
  ];
}

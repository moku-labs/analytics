/**
 * @file The issues module (build stage 5): after the hourly batch, raw fingerprints with no issue
 * yet are resolved through the source maps and attached to the issue of their grouping key, or a
 * new issue is made, at most the run's bound of them. One read of the pending raw fingerprints,
 * one resolution of their top frames, one `batch()` of writes.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { ProjectsModule } from "../projects/api";
import { counting, rowsWritten } from "../rollup/sql";
import {
  cacheStatements,
  type FrameAsk,
  frameKey,
  type SourceFrame,
  type SourcemapsModule
} from "../sourcemaps/api";
import { groupingKey, topPositions } from "./fingerprint";
import { type Attachment, afterAttach, attachStatements, type PacketWindow } from "./sql";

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

/** A raw fingerprint with no issue yet. */
type PendingRaw = {
  raw: string;
  build: number;
  platform: string;
  type: string;
  message: string;
  frames: string;
};

/**
 * The stored frames of a raw fingerprint.
 *
 * @param text - `issue_raw.frames`, a JSON array of stack lines.
 * @returns The lines; none for a value that is not such an array.
 */
function framesOf(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(line => typeof line === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The issue of one raw fingerprint: the grouping key and the top frame, from its frames after the
 * map.
 *
 * @param pending - The raw fingerprint.
 * @param tops - Its top stack lines with a position.
 * @param frames - The resolved frames of the run.
 * @returns The attachment.
 */
function attachmentOf(
  pending: PendingRaw,
  tops: readonly string[],
  frames: ReadonlyMap<string, SourceFrame | undefined>
): Attachment {
  const mapped = tops
    .map(raw => frames.get(frameKey({ build: pending.build, platform: pending.platform, raw })))
    .filter(frame => frame !== undefined);
  const [first] = mapped;
  const key = groupingKey(pending.type, pending.message, mapped);
  if (!first) {
    const frame = tops[0] ?? framesOf(pending.frames)[0] ?? "";
    return { raw: pending.raw, key, frame, file: "", line: 0, mapped: false };
  }
  const name = first.file.split("/").at(-1) ?? first.file;
  return {
    raw: pending.raw,
    key,
    frame: `${name}:${first.line}`,
    file: first.file,
    line: first.line,
    mapped: true
  };
}

/**
 * Builds the issues module over the game databases and the sourcemaps module.
 *
 * @param projects - The projects module.
 * @param sourcemaps - The sourcemaps module.
 * @returns The module.
 */
export function createIssuesApi(
  projects: ProjectsModule,
  sourcemaps: SourcemapsModule
): IssuesModule {
  const resolve = async (
    env: WorkerEnv,
    project: string,
    limit: number,
    window: PacketWindow
  ): Promise<IssuesRun> => {
    if (limit <= 0) return { resolved: 0, rows: 0 };
    const database = projects.db(project).prepare(env);
    const read = await database
      .prepare(
        "SELECT raw, build, platform, type, message, frames FROM issue_raw WHERE issue IS NULL ORDER BY sample_packet, sample_index LIMIT ?"
      )
      .bind(limit)
      .all<PendingRaw>();
    const pending = read.results.map(raw => ({ raw, tops: topPositions(framesOf(raw.frames)) }));
    if (pending.length === 0) return { resolved: 0, rows: 0 };
    const asks: FrameAsk[] = pending.flatMap(({ raw, tops }) =>
      tops.map(line => ({ build: raw.build, platform: raw.platform, raw: line }))
    );
    const { frames, fresh } = await sourcemaps.resolveFrames(env, project, asks);
    const attachments = pending.map(({ raw, tops }) => attachmentOf(raw, tops, frames));
    const results = await database.batch(
      counting(database, [
        ...cacheStatements(database, fresh),
        ...attachments.flatMap(attach => attachStatements(database, attach)),
        ...afterAttach(
          database,
          window,
          attachments.map(attach => attach.raw)
        )
      ])
    );
    return { resolved: attachments.length, rows: rowsWritten(results) };
  };
  return { resolve };
}

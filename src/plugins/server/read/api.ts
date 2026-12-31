/**
 * @file The read module (build stage 4: metrics, sessions, quality summary; stage 6: the rest):
 * composes the read groups. Every method runs through `guarded` (`./guard`): the role table, the
 * input check, the query on the game database, the audit row. While `config.crashesMeasured` is
 * `false` the answers leave without their crash numbers (`./crashes`). Never throws.
 */
import type { Page, ReadResult, ServerContext } from "../types";
import { healthWithoutCrashes, metricWithoutCrashes, playerWithoutCrashes } from "./crashes";
import { guarded, ok, type ReadModules, refused } from "./guard";
import { historyOf } from "./history";
import {
  isHealthQuery,
  isHistoryInput,
  isIssueInput,
  isIssueStatusInput,
  isIssuesQuery,
  isMetricsQuery,
  isPacketInput,
  isPlayerIdInput,
  isPlayerInput,
  isRangeInput,
  isRecordInput,
  isRecordsQuery,
  isSummaryInput,
  isUniqueQuery
} from "./input";
import { getIssue, listIssues, setIssueStatus } from "./issues";
import { queryMetric } from "./metrics";
import { deleteOf, exportOf, playerOf, uniqueOf } from "./players";
import { createReadProjectsApi } from "./projects";
import { queryQuarantine, querySummary } from "./quality";
import { readRecord, readSession, searchRecords } from "./records";
import { queryHealth } from "./sessions";
import type { ReadApi, RecordRow } from "./types";

/**
 * The packet ids a `records.search` page returned, for its audit row.
 *
 * @param page - The page.
 * @returns The audit detail.
 */
function packetsOf(page: Page<RecordRow>): { packets: string[] } {
  return { packets: [...new Set(page.rows.map(row => row.packet))] };
}

/**
 * Builds the read methods: every method of contract 03 as changed by 07, 08, 09 and 10.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects, audit and players modules.
 * @returns The read API.
 */
export function createReadApi(ctx: ServerContext, modules: ReadModules): ReadApi {
  /**
   * An answer as given when the deployment measures crashes, else without its crash numbers.
   *
   * @param result - The answer of the query, or its refusal.
   * @param without - Takes the crash numbers out.
   * @returns The answer to send.
   */
  const measured = <T>(result: ReadResult<T>, without: (value: T) => T): ReadResult<T> =>
    ctx.config.crashesMeasured || !result.ok ? result : ok(without(result.value));
  return {
    projects: createReadProjectsApi(ctx, modules),
    metrics: {
      query: guarded(ctx, modules, "metrics.query", isMetricsQuery, async (input, scope) => {
        const schemas = [...scope.found.schemas.values()];
        const answer = await queryMetric(scope.database, input, Date.now(), schemas);
        return measured(ok(answer), metricWithoutCrashes);
      })
    },
    sessions: {
      health: guarded(ctx, modules, "sessions.health", isHealthQuery, async (input, scope) =>
        measured(ok(await queryHealth(scope.database, input, Date.now())), healthWithoutCrashes)
      )
    },
    quality: {
      summary: guarded(ctx, modules, "quality.summary", isSummaryInput, async (input, scope) =>
        ok(await querySummary(scope.database, input))
      ),
      quarantine: guarded(
        ctx,
        modules,
        "quality.quarantine",
        isRangeInput,
        async (input, scope) => {
          const page = await queryQuarantine(scope.database, input);
          return page ? ok(page) : refused(400, "bad-input");
        }
      )
    },
    issues: {
      list: guarded(ctx, modules, "issues.list", isIssuesQuery, listIssues),
      get: guarded(ctx, modules, "issues.get", isIssueInput, (input, scope) =>
        getIssue(input.issue, scope, Date.now())
      ),
      setStatus: guarded(ctx, modules, "issues.setStatus", isIssueStatusInput, setIssueStatus)
    },
    records: {
      search: guarded(ctx, modules, "records.search", isRecordsQuery, searchRecords, packetsOf),
      session: guarded(ctx, modules, "records.session", isPacketInput, readSession),
      get: guarded(ctx, modules, "records.get", isRecordInput, readRecord)
    },
    players: {
      unique: guarded(ctx, modules, "players.unique", isUniqueQuery, (input, scope) =>
        uniqueOf(ctx, modules.players, input, scope)
      ),
      get: guarded(ctx, modules, "players.get", isPlayerIdInput, async (input, scope) =>
        measured(await playerOf(modules.players, input, scope), playerWithoutCrashes)
      ),
      export: guarded(ctx, modules, "players.export", isPlayerInput, async (input, scope) =>
        measured(await exportOf(modules.players, input, scope), playerWithoutCrashes)
      ),
      history: guarded(ctx, modules, "players.history", isHistoryInput, (input, scope) =>
        historyOf(modules.players, input, scope)
      ),
      delete: guarded(ctx, modules, "players.delete", isPlayerInput, (input, scope) =>
        deleteOf(modules.players, input, scope)
      )
    }
  };
}

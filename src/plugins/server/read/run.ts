/**
 * @file `projects.run` (delta S1.4, owner's answer 1): an admin runs the named kinds of scheduled
 * work for one game now, in the request, in the order given, under a budget of its own: the
 * request's `subrequests` calls (the guard's lookup and the audit row reserved) and its 20 s. A
 * kind that is not done stops the run; the answer says so and the caller repeats the same body,
 * which skips, at the cost of their own check, the kinds already done.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { counted, hourlyCalls, left, retentionCalls, type Spent, stopNote } from "../bounds";
import type { OneRun, RunsModule, ServerContext } from "../types";
import { ok, type Query } from "./guard";
import type { RunAnswer, RunInput, RunKind } from "./types";

/** Calls a hand run holds from the start: the guard's lookup and the audit row after the run. */
const heldCalls = 2;

/** The kind named when the input holds none; the input check lets at least one through, so this never shows. */
const lastKindFallback: RunKind = "hourly";

/**
 * Repeats one part while it is not done and its calls are left.
 *
 * @param spent - What the request has spent.
 * @param need - The calls one more part takes at most.
 * @param part - The part.
 * @returns What the parts did together; the note is the budget's when it stopped them.
 */
async function repeated(spent: Spent, need: number, part: () => Promise<OneRun>): Promise<OneRun> {
  let rows = 0;
  while (left(spent, need)) {
    const done = await part();
    rows += done.rows;
    if (done.done || done.note !== "") return { ...done, rows };
  }
  return { done: false, rows, note: stopNote(spent) };
}

/**
 * One kind of a hand run for one game.
 *
 * @param runs - The one-game runs.
 * @param kind - The kind.
 * @param env - The request's bindings, counted into `spent`.
 * @param input - The project and the budget.
 * @param input.project - The project id.
 * @param input.spent - What the request has spent.
 * @returns What the kind did and whether it is done.
 */
async function kindOf(
  runs: RunsModule,
  kind: RunKind,
  env: WorkerEnv,
  input: { project: string; spent: Spent }
): Promise<OneRun> {
  const { project, spent } = input;
  if (kind === "hourly") {
    return repeated(spent, hourlyCalls, () => runs.hourlyOne(env, project, spent));
  }
  if (kind === "daily") return runs.nightOne(env, project, spent);
  if (kind === "forget") return runs.forget(env, project, spent, { byHand: true });
  return repeated(spent, retentionCalls, async () => {
    const report = await runs.retention(env, project, Date.now(), { byHand: true });
    return { done: !report.more, rows: report.rows, note: "" };
  });
}

/**
 * The answer's note: the budget's reason, never an error text.
 *
 * @param note - The note of the kind that stopped.
 * @returns `"calls"`, `"time"`, or nothing.
 */
function budgetNote(note: string): Pick<RunAnswer, "note"> {
  return note === "calls" || note === "time" ? { note } : {};
}

/**
 * Builds the query of `projects.run`.
 *
 * @param ctx - The plugin context.
 * @param runs - The one-game runs.
 * @returns The query; the guard wraps it with the role, the input check and the audit row.
 * @example
 * await runQuery(ctx, runs)({ project: "mm7k2", kinds: ["hourly"] }, scope); // { ok: true, value: { done: true, kind: "hourly", calls: 9, rows: 340 } }
 */
export function runQuery(ctx: ServerContext, runs: RunsModule): Query<RunInput, RunAnswer> {
  return async (input, scope) => {
    // Spend a budget of the request's own: its calls (two held) and its 20 s.
    const spent: Spent = { started: Date.now(), calls: heldCalls, limit: ctx.config.subrequests };
    const env = counted(spent, scope.env);

    // Run the kinds in order until one is not done; the answer names that kind and why it stopped.
    let rows = 0;
    for (const kind of input.kinds) {
      const done = await kindOf(runs, kind, env, { project: input.project, spent });
      rows += done.rows;
      if (!done.done) {
        return ok({ done: false, kind, calls: spent.calls, rows, ...budgetNote(done.note) });
      }
    }

    // Answer for the last kind, the one that finished the run.
    const kind = input.kinds.at(-1) ?? lastKindFallback;
    return ok({ done: true, kind, calls: spent.calls, rows });
  };
}

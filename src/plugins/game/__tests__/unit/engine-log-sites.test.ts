// The guard of incident 2026-12-11: the engine caught an exception, logged it, and no problem could
// be shown. This reads every `log.error(` call of the installed `@moku-labs/game` and sends each one
// that carries an exception through the real logger of `@moku-labs/common` into the log sink.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createLogSink } from "../../records/sink";
import { type Site, sitesOf, sitesUnder, variableEvent } from "../fixtures/engine-sites";
import { realLog } from "../fixtures/log";
import { started } from "../fixtures/scope";

/**
 * The built engine, as a game bundles it. `MOKU_ENGINE_SOURCES` points the same check at another
 * copy, such as the sources of an engine version that is not installed yet.
 */
const engine =
  process.env.MOKU_ENGINE_SOURCES ??
  fileURLToPath(new URL("../../../../../node_modules/@moku-labs/game/dist", import.meta.url));

/**
 * The calls that catch something and pass it in a way the log sink does not read, or whose data
 * the call does not show: each stays a log record, for the reason given. A new one must be added
 * here by hand, with its reason, or passed as the third argument of `log.error`.
 */
const listed: Readonly<Record<string, string>> = {
  "renderer:warm-invalid": "passes only `error.message`, under `message`; asked of the engine",
  "text:font-replace-failed": "passes only `reasonOf(error)`; asked of the engine",
  "effects:wgsl": "a shader compile message with its line: no thrown value, no stack",
  "effects:glsl": "a shader compile message with its line: no thrown value, no stack",
  "effects:broken": "a diagnosis with a reason and a message, no thrown value",
  "assets:replace-failed": "a failure with a path and a reason, no thrown value",
  "anim:target-missing": "a diagnosis, no thrown value",
  "renderer:gpu-lost": "the engine's record of a loss; `error.gpu-lost` comes from the lifecycle",
  [variableEvent]: "`logOnce` of the ui: the diagnosis of a broken row, no thrown value"
};

/** The calls that pass `String(error)`: an error record with the message and no stack. */
const messageOnly: Readonly<Record<string, string>> = {
  "assets: a companion failed to unload": "passes `String(error)`; asked of the engine",
  "assets: bundle failed": "passes `String(error)`; asked of the engine"
};

/** The calls whose error is recorded by another path, so the sink makes no record. */
const elsewhere: Readonly<Record<string, string>> = {
  "flow:error": "the hook `flow:error` records `error.flow`"
};

/** What a person typed into the game, which a log entry's data may hold. */
const typed = "typed by a person";

/** The event a call with a variable event is tried with. */
const triedEvent = "world:variable-event";

/**
 * Makes the call of a site on a real log with the plugin's sink, and reads the records it left.
 *
 * @param site - The call.
 * @returns The records after the session start, and the exception that was thrown.
 */
function tried(site: Site) {
  const { scope, kit, state } = started();
  const log = realLog();
  log.addSink(createLogSink(scope, kit));
  const error = new TypeError("boom");
  const event = site.event === variableEvent ? triedEvent : site.event;

  if (site.kind === "third") log.error(event, { note: typed }, error);
  else if (site.kind === "raw") log.error(event, { note: typed, error });
  else log.error(event, { note: typed, error: String(error) });

  const records = state.records.buffer.filter(({ name }) => !name.startsWith("session."));
  return { records, error, event };
}

/**
 * What is wrong with one call that carries an exception, or `undefined`.
 *
 * @param site - The call.
 * @returns The problem.
 */
function carriedProblem(site: Site): string | undefined {
  const { records, error, event } = tried(site);
  if (Object.hasOwn(elsewhere, site.event)) {
    return records.length === 0 ? undefined : "is recorded elsewhere and by the sink";
  }
  if (site.kind === "text" && !Object.hasOwn(messageOnly, site.event)) {
    return "passes only the text of the exception and is not listed in `messageOnly`";
  }

  const [record, ...rest] = records;
  const stack = site.kind === "text" ? "" : error.stack;
  const isError =
    rest.length === 0 &&
    record?.name === "error.exception" &&
    record.a.type === event &&
    String(record.a.message).includes("boom") &&
    record.a.stack === stack &&
    record.a.handled === true;
  if (!isError) return `gives ${JSON.stringify(records)}`;
  return JSON.stringify(records).includes(typed) ? "sends the entry's data" : undefined;
}

/**
 * Every call that would leave the problems page blind: one that carries an exception and gives no
 * error record with its message and stack, and one that hides a caught value and is not listed.
 *
 * @param sites - The calls.
 * @returns One line per problem.
 */
function problemsOf(sites: readonly Site[]): string[] {
  return sites.flatMap(site => {
    if (site.kind === "plain") return [];
    const isUnread = site.kind === "hidden" || site.kind === "opaque";
    const unlisted = Object.hasOwn(listed, site.event) ? undefined : "is not listed in `listed`";
    const problem = isUnread ? unlisted : carriedProblem(site);
    return problem === undefined ? [] : [`${site.where} ${site.text}: ${problem}`];
  });
}

describe("the engine's log.error calls", () => {
  const sites = sitesUnder(engine, [".mjs", ".ts", ".tsx"]);

  // Bug: the scan reads nothing (the package moved its files) and the guard below passes on air; or
  // the two sources lost from the design, the stop of the graph and a failed hook, left the engine.
  it("finds the engine's calls, the stop of the graph and the failed hook among them", () => {
    const found = new Set(sites.map(({ event, kind }) => `${event} | ${kind}`));

    expect(sites.length).toBeGreaterThan(50);
    expect([...found]).toEqual(
      expect.arrayContaining([
        "ui:root-failed | third",
        "[game] The graph stopped. | third",
        "game: a hook failed | third",
        "game: failed | raw",
        "input: an onTap listener threw | raw",
        "assets: bundle failed | text",
        "flow:error | third"
      ])
    );
  });

  // Bug (incident 2026-12-11): an exception the engine caught and logged reaches the server as a
  // log line without its message and stack, so no problem exists for it.
  it("every call that carries an exception gives one error record with its message and stack", () => {
    expect(problemsOf(sites)).toEqual([]);
  });

  // Bug: a new engine call passes its exception in a way the sink does not read, and nothing fails.
  it("a call that passes a caught value another way, or data it does not show, is a problem until listed", () => {
    const fresh = [
      'ctx.log.error("save:write-failed", { slot, cause: error });',
      'ctx.log.error("save:write-failed", payload);',
      'ctx.log.error("save:write-failed", { slot, error: String(error) });'
    ].join("\n");

    expect(problemsOf(sitesOf(fresh, "new.ts"))).toHaveLength(3);
    expect(
      problemsOf(sitesOf('log.error("save:write-failed", { slot }, error);', "new.ts"))
    ).toEqual([]);
  });
});

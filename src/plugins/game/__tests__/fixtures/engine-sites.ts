/**
 * @file Reads every `log.error(` call out of source text (the installed `@moku-labs/game` bundle,
 * or the engine's sources) and says how each one carries the exception it caught.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * How a `log.error` call carries an exception.
 *
 * - `third`: as the third argument; the logger writes its message and stack under `data.error`.
 * - `raw`: the thrown value itself inside the data, under `error`.
 * - `text`: `String(error)` under `error`: a message, no stack.
 * - `hidden`: the data names a caught value in a way the log sink does not read.
 * - `opaque`: the data is a variable, so the call does not show what it holds.
 * - `plain`: no exception.
 */
export type SiteKind = "third" | "raw" | "text" | "hidden" | "opaque" | "plain";

/** One `log.error` call. */
export type Site = {
  /** The file and the line, for the failure message. */
  where: string;
  /** The event when it is a string literal, else `(variable)`. */
  event: string;
  /** How it carries the exception. */
  kind: SiteKind;
  /** The call as written, on one line. */
  text: string;
};

/** The event of a call whose first argument is not a string literal. */
export const variableEvent = "(variable)";

const openers = "([{";
const closers = ")]}";
const quotes = "\"'`";

/**
 * The index after the string that starts at `from`.
 *
 * @param text - The source text.
 * @param from - The index of the opening quote.
 * @returns The index after the closing quote.
 */
function afterString(text: string, from: number): number {
  const quote = text[from];
  let index = from + 1;
  while (index < text.length && text[index] !== quote) index += text[index] === "\\" ? 2 : 1;
  return index + 1;
}

/**
 * The arguments of the call whose opening bracket is right before `from`, split at the top-level
 * commas; brackets and strings inside an argument are skipped as a whole.
 *
 * @param text - The source text.
 * @param from - The index after the opening bracket.
 * @returns The arguments, trimmed, and the index after the closing bracket.
 */
function argumentsAt(text: string, from: number): { parts: string[]; end: number } {
  const parts: string[] = [];
  let depth = 0;
  let start = from;
  let index = from;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (quotes.includes(char)) {
      index = afterString(text, index);
      continue;
    }
    if (closers.includes(char) && depth === 0) break;
    if (openers.includes(char)) depth += 1;
    else if (closers.includes(char)) depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
    index += 1;
  }
  const last = text.slice(start, index).trim();
  return { parts: last === "" ? parts : [...parts, last], end: index + 1 };
}

/** An `error` key of an object literal, shorthand or with a value. */
const errorKey = /(?:^|[{,])\s*error\s*(?:[,}:])/;

/** An `error` key whose value is the text of the thrown value. */
const errorText = /(?:^|[{,])\s*error\s*:\s*String\(/;

/** A name a caught value usually has. */
const caughtName = /\b(?:error|err|cause|reason|failure|exception|thrown)\b/i;

/** No data: the argument is left out or `undefined`. */
const noData: ReadonlySet<string | undefined> = new Set([undefined, "void 0", "undefined"]);

/**
 * How a call carries an exception, from its data and third arguments.
 *
 * @param data - The second argument as written, or `undefined`.
 * @param third - The third argument as written, or `undefined`.
 * @returns The kind.
 * @example
 * kindOf("{ entity, error }", undefined); // "raw"
 */
export function kindOf(data: string | undefined, third: string | undefined): SiteKind {
  if (!noData.has(third)) return "third";
  if (data === undefined || noData.has(data)) return "plain";
  if (errorText.test(data)) return "text";
  if (errorKey.test(data)) return "raw";
  if (caughtName.test(data)) return "hidden";
  return data.includes("{") ? "plain" : "opaque";
}

/**
 * Every `log.error(` call of one source text.
 *
 * @param text - The source text.
 * @param file - Its name, for `where`.
 * @returns The calls, in order.
 * @example
 * sitesOf('ctx.log.error("ui:root-failed", { root }, asError(error));', "a.ts")[0]?.kind; // "third"
 */
export function sitesOf(text: string, file: string): Site[] {
  const sites: Site[] = [];
  const call = /\blog\.error\(/g;
  for (let match = call.exec(text); match !== null; match = call.exec(text)) {
    const { parts, end } = argumentsAt(text, match.index + match[0].length);
    const [event = "", data, third] = parts;
    const literal = /^(["'`])(.*)\1$/s.exec(event);
    sites.push({
      where: `${file}:${text.slice(0, match.index).split("\n").length}`,
      event: literal?.[2] ?? variableEvent,
      kind: kindOf(data, third),
      text: text.slice(match.index, end).replaceAll(/\s+/g, " ")
    });
  }
  return sites;
}

/**
 * Every `log.error(` call under a folder, in the files whose name has one of the endings; test
 * folders are left out.
 *
 * @param folder - The folder.
 * @param endings - The file endings to read.
 * @returns The calls.
 * @example
 * sitesUnder("node_modules/@moku-labs/game/dist", [".mjs"]);
 */
export function sitesUnder(folder: string, endings: readonly string[]): Site[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sitesUnder(file, endings);
    const isRead = endings.some(ending => entry.name.endsWith(ending));
    return isRead ? sitesOf(readFileSync(file, "utf8"), file) : [];
  });
}

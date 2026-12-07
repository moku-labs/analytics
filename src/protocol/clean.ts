/**
 * @file The schema input as `defineSchema` and `schemaFrom` take it: every entry checked, the ones
 * that cannot be used left out and described in a problem list. Internal to the protocol.
 */
import { limits } from "./limits";
import { isIdentifier, isRecord } from "./read";
import type { FieldKind, SchemaInput } from "./types";

/** The problem list a pass fills, one line per entry left out. */
type Problems = string[];

/** Cleans one entry: its usable value, or `undefined` with a line in `problems`. */
type Cleaner<T> = (raw: unknown, label: string, problems: Problems) => T | undefined;

/** A progress track as a schema holds it. */
type Track = { steps: string[]; path?: string[] };

const versionPattern = /^\d{1,9}-\d{1,9}-\d{1,9}$/;
const gamePattern = /^[\w ./+()-]{1,64}$/;
const nameRule = "is not a name (1 to 64 of A-Z a-z 0-9 . _ / -)";
const derivedKeys = new Set(["names", "places", "fields", "problems"]);

/**
 * A short description of a value for a problem line, without printing what it holds.
 *
 * @param value - The value.
 * @returns A quoted string or the type.
 */
function shown(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : typeof value;
}

/**
 * A list of names: each an identifier, no duplicate, not empty.
 *
 * @param raw - The list.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The names, or `undefined` when none can be used.
 */
function cleanNames(raw: unknown, label: string, problems: Problems): string[] | undefined {
  if (!Array.isArray(raw)) {
    problems.push(`${label}: not a list`);
    return undefined;
  }
  const names: string[] = [];
  for (const entry of raw) {
    if (!isIdentifier(entry)) problems.push(`${label}: ${shown(entry)} ${nameRule}`);
    else if (names.includes(entry)) problems.push(`${label}: duplicate ${shown(entry)}`);
    else names.push(entry);
  }
  if (names.length > 0) return names;
  problems.push(`${label}: an empty list`);
  return undefined;
}

/**
 * A save path: a list of keys of 1 to 64 characters.
 *
 * @param raw - The path.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The path, or `undefined` when it cannot be used.
 */
function cleanPath(raw: unknown, label: string, problems: Problems): string[] | undefined {
  const path: string[] = [];
  for (const key of Array.isArray(raw) ? raw : []) {
    if (typeof key === "string" && key.length > 0 && key.length <= 64) path.push(key);
  }
  if (path.length > 0 && Array.isArray(raw) && path.length === raw.length) return path;
  problems.push(`${label}: not a save path (a list of keys)`);
  return undefined;
}

/**
 * An object whose keys are names, each value cleaned by `clean`.
 *
 * @param raw - The object.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @param clean - The cleaner of one value.
 * @returns The usable entries, possibly none, or `undefined` when it is not an object.
 */
function cleanTable<T>(
  raw: unknown,
  label: string,
  problems: Problems,
  clean: Cleaner<T>
): Record<string, T> | undefined {
  if (!isRecord(raw)) {
    problems.push(`${label}: not an object`);
    return undefined;
  }
  const entries: [string, T][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!isIdentifier(key)) {
      problems.push(`${label}: ${shown(key)} ${nameRule}`);
      continue;
    }
    const cleaned = clean(value, `${label}.${key}`, problems);
    if (cleaned !== undefined) entries.push([key, cleaned]);
  }
  return Object.fromEntries(entries);
}

/**
 * A table that is left out when nothing of it can be used.
 *
 * @param clean - The cleaner of one value.
 * @returns The cleaner of the table.
 */
function table<T>(clean: Cleaner<T>): Cleaner<Record<string, T>> {
  return (raw, label, problems) => {
    const cleaned = cleanTable(raw, label, problems, clean);
    return cleaned && Object.keys(cleaned).length > 0 ? cleaned : undefined;
  };
}

/**
 * The kind of one field of a log event or a free event.
 *
 * @param raw - The kind.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The kind, or `undefined` when it cannot be used.
 */
function cleanKind(raw: unknown, label: string, problems: Problems): FieldKind | undefined {
  if (raw === "number" || raw === "boolean") return raw;
  if (Array.isArray(raw)) return cleanNames(raw, label, problems);
  problems.push(`${label}: ${shown(raw)} is not "number", "boolean" or a list of values`);
  return undefined;
}

/**
 * The fields of one log event or free event. Says so when more than two fields are keys: only the
 * first two group the counts.
 *
 * @param raw - The fields.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The fields, possibly none.
 */
function cleanFields(
  raw: unknown,
  label: string,
  problems: Problems
): Record<string, FieldKind> | undefined {
  const fields = cleanTable(raw, label, problems, cleanKind);
  const keys = Object.values(fields ?? {}).filter(kind => kind !== "number");
  if (keys.length > 2) {
    problems.push(`${label}: ${keys.length} key fields; only the first two group the counts`);
  }
  return fields;
}

/**
 * A progress track: its steps and the optional save path.
 *
 * @param raw - The track.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The track, or `undefined` when it has no usable step.
 */
function cleanTrack(raw: unknown, label: string, problems: Problems): Track | undefined {
  if (!isRecord(raw)) {
    problems.push(`${label}: not an object with steps`);
    return undefined;
  }
  const steps = cleanNames(raw.steps, `${label}.steps`, problems);
  if (steps === undefined) return undefined;
  if (raw.path === undefined) return { steps };
  const path = cleanPath(raw.path, `${label}.path`, problems);
  return path ? { steps, path } : { steps };
}

/**
 * The game's name, `from.game`: an envelope string of 1 to 64 characters.
 *
 * @param raw - The name.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The name, or `undefined`.
 */
function cleanGame(raw: unknown, label: string, problems: Problems): string | undefined {
  if (typeof raw === "string" && gamePattern.test(raw)) return raw;
  problems.push(`${label}: not 1 to 64 of A-Z a-z 0-9 space . _ + / ( ) -`);
  return undefined;
}

/**
 * A place of `where`: a name.
 *
 * @param raw - The place.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The place, or `undefined`.
 */
function cleanPlace(raw: unknown, label: string, problems: Problems): string | undefined {
  if (isIdentifier(raw)) return raw;
  problems.push(`${label}: ${shown(raw)} ${nameRule}`);
  return undefined;
}

/**
 * The support link: an address that is not empty and a subject.
 *
 * @param raw - The support entry.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The entry, or `undefined`.
 */
function cleanSupport(
  raw: unknown,
  label: string,
  problems: Problems
): { address: string; subject: string } | undefined {
  const fields: Record<string, unknown> = isRecord(raw) ? raw : {};
  const { address, subject } = fields;
  if (typeof address === "string" && address.length > 0 && typeof subject === "string") {
    return { address, subject };
  }
  problems.push(`${label}: not { address, subject }`);
  return undefined;
}

/** The parts of an error context an exclude path may start with. */
const excludeRoots: ReadonlySet<unknown> = new Set(["player", "session", "flow", "inputs", "logs"]);

/** The most keys of one exclude path. */
const excludeKeys = 10;

/**
 * One exclude path: 1 to 10 keys of 1 to 64 characters, the first a part of the context.
 *
 * @param raw - The path.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The path, or `undefined` when it cannot be used.
 */
function cleanExcludePath(raw: unknown, label: string, problems: Problems): string[] | undefined {
  const isPath = Array.isArray(raw) && raw.length > 0 && raw.length <= excludeKeys;
  const path = isPath ? cleanPath(raw, label, problems) : undefined;
  if (!isPath) problems.push(`${label}: not a list of 1 to ${excludeKeys} keys`);
  if (path === undefined) return undefined;
  if (excludeRoots.has(path[0])) return path;
  problems.push(`${label}: does not start with player, session, flow, inputs or logs`);
  return undefined;
}

/**
 * The error context entry: `exclude`, at most `limits.context.exclude` paths; the paths past it
 * and the bad ones are left out and listed.
 *
 * @param raw - The entry.
 * @param label - Where it is, for the problem lines.
 * @param problems - The problem list.
 * @returns The entry, or `undefined` when nothing of it can be used.
 */
function cleanContext(
  raw: unknown,
  label: string,
  problems: Problems
): { exclude: string[][] } | undefined {
  const exclude = isRecord(raw) ? raw.exclude : undefined;
  if (!Array.isArray(exclude)) {
    problems.push(`${label}: not { exclude: [[...keys]] }`);
    return undefined;
  }
  const most = limits.context.exclude;
  if (exclude.length > most) {
    problems.push(`${label}.exclude: ${exclude.length} paths; the first ${most} are used`);
  }
  const paths: string[][] = [];
  for (const [index, path] of exclude.slice(0, most).entries()) {
    const cleaned = cleanExcludePath(path, `${label}.exclude[${index}]`, problems);
    if (cleaned !== undefined) paths.push(cleaned);
  }
  return paths.length > 0 ? { exclude: paths } : undefined;
}

const cleaners: { [K in Exclude<keyof SchemaInput, "version">]-?: Cleaner<SchemaInput[K]> } = {
  game: cleanGame,
  progress: table(cleanTrack),
  economy: table(cleanPath),
  offers: cleanNames,
  products: cleanNames,
  where: table(cleanPlace),
  consent: cleanPath,
  support: cleanSupport,
  log: table(cleanFields),
  events: table(cleanFields),
  context: cleanContext
};

/**
 * Whether a key is an optional key of a schema input.
 *
 * @param key - The key.
 * @returns Whether `cleaners` has it.
 */
function isCleanerKey(key: string): key is keyof typeof cleaners {
  return Object.hasOwn(cleaners, key);
}

/**
 * The usable part of a schema input. Without a valid version nothing of it is used.
 *
 * @param raw - The input as given, or as stored and parsed.
 * @param problems - The problem list, filled with what was left out.
 * @returns The clean input, or `undefined` when it has no valid version.
 */
export function cleanInput(raw: unknown, problems: Problems): SchemaInput | undefined {
  if (!isRecord(raw)) {
    problems.push("the schema is not an object");
    return undefined;
  }
  if (typeof raw.version !== "string" || !versionPattern.test(raw.version)) {
    problems.push(`version: ${shown(raw.version)} is not "MODEL-REVISION-ADDITION", like "1-0-0"`);
    return undefined;
  }
  const input: SchemaInput = { version: raw.version };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "version" || derivedKeys.has(key) || value === undefined) continue;
    if (!isCleanerKey(key)) {
      problems.push(`${key}: not a key of a schema`);
      continue;
    }
    const cleaned = cleaners[key](value, key, problems);
    if (cleaned !== undefined) Object.assign(input, { [key]: cleaned });
  }
  return input;
}

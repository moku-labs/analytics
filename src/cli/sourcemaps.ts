/**
 * @file The source-map compiler and the upload (contract 02 "Source maps", contract 05; build
 * stage 5). The compiled lookup file is written and read by `src/plugins/server/lookup.ts`, the
 * one owner of the format.
 */
import { type LookupRecord, writeLookup } from "../plugins/server/lookup";
import type { CliResult, UploadIo, UploadMapsInput } from "./types";

const base64Digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const digitOf = new Map([...base64Digits].map((character, value) => [character, value]));

/** The fields of a version 3 source map the compiler reads. */
type RawMap = {
  version: number;
  sources: (string | null)[];
  names?: string[];
  mappings: string;
  sourceRoot?: string;
};

/**
 * Whether a parsed value is a version 3 source map the compiler can read.
 *
 * @param value - The parsed JSON.
 * @returns Whether it is one.
 */
function isRawMap(value: unknown): value is RawMap {
  if (typeof value !== "object" || value === null) return false;
  const map = value as Partial<RawMap>;
  return map.version === 3 && Array.isArray(map.sources) && typeof map.mappings === "string";
}

/**
 * The source file names with the map's `sourceRoot` in front.
 *
 * @param map - The map.
 * @returns One name per source.
 */
function sourceNames(map: RawMap): string[] {
  const root = map.sourceRoot ?? "";
  const prefix = root === "" || root.endsWith("/") ? root : `${root}/`;
  return map.sources.map(source => `${prefix}${source ?? ""}`);
}

/** The bit of a base64 digit that says another digit of the same number follows. */
const VLQ_CONTINUATION_BIT = 32;

/** The five low bits of a base64 digit: the part of the number it carries. */
const VLQ_VALUE_MASK = 31;

/** What one more digit of a number is worth: five bits, so 32 times the digit before it. */
const VLQ_RADIX = 32;

/** The reader over a `mappings` string: the VLQ at its position and where a segment ends. */
type MappingsReader = {
  /** Whether the whole string is read. */
  done(): boolean;
  /** The character at the position, `undefined` at the end. */
  peek(): string | undefined;
  /** Moves one character on. */
  skip(): void;
  /** Whether the position is at the end of the string or at a `,` or `;`. */
  atSeparator(): boolean;
  /** Reads one signed base64 VLQ number and moves past it. */
  vlq(): number;
};

/** What every segment adds to: all fields of a segment are relative to the one before it. */
type MappingsState = {
  line: number;
  column: number;
  source: number;
  sourceLine: number;
  sourceColumn: number;
  name: number;
};

/**
 * A reader that walks a `mappings` string one character or one VLQ number at a time.
 *
 * @param mappings - The `mappings` string.
 * @returns The reader.
 */
function createMappingsReader(mappings: string): MappingsReader {
  let at = 0;
  const atSeparator = () => at >= mappings.length || mappings[at] === "," || mappings[at] === ";";
  const vlq = (): number => {
    let value = 0;
    let scale = 1;
    let digit = VLQ_CONTINUATION_BIT;
    while (digit & VLQ_CONTINUATION_BIT) {
      digit = digitOf.get(mappings[at] ?? "") ?? -1;
      if (digit < 0) throw new Error(`bad mappings character at ${at}`);
      value += (digit & VLQ_VALUE_MASK) * scale;
      scale *= VLQ_RADIX;
      at += 1;
    }
    // The lowest bit of the number is its sign.
    return value % 2 === 1 ? -(value - 1) / 2 : value / 2;
  };
  return {
    done: () => at >= mappings.length,
    peek: () => mappings[at],
    skip: () => {
      at += 1;
    },
    atSeparator,
    vlq
  };
}

/**
 * Reads one segment: the generated column, then the source, its line and column and the name when
 * the segment has them. Moves the running values of `state` on.
 *
 * @param reader - The reader, at the start of a segment.
 * @param state - The running values.
 * @param lookups - The source file names and the function names the segment indexes.
 * @param lookups.sources - The source file names.
 * @param lookups.names - The function names.
 * @returns The record of the segment.
 */
function readSegment(
  reader: MappingsReader,
  state: MappingsState,
  lookups: { sources: string[]; names: string[] }
): LookupRecord {
  state.column += reader.vlq();
  const record: LookupRecord = {
    line: state.line,
    column: state.column,
    source: undefined,
    sourceLine: 0,
    name: undefined
  };
  if (reader.atSeparator()) return record;

  state.source += reader.vlq();
  state.sourceLine += reader.vlq();
  state.sourceColumn += reader.vlq();
  record.source = lookups.sources[state.source];
  record.sourceLine = state.sourceLine + 1;
  if (reader.atSeparator()) return record;

  state.name += reader.vlq();
  record.name = lookups.names[state.name];
  return record;
}

/**
 * Decodes the `mappings` string: base64 VLQ segments, `,` between segments, `;` between lines.
 *
 * @param map - The map.
 * @returns One record per segment.
 * @throws {Error} On a character that is not base64.
 */
function decodeMappings(map: RawMap): LookupRecord[] {
  // The cursor over the text, the names the segments index and the running values.
  const reader = createMappingsReader(map.mappings);
  const lookups = { sources: sourceNames(map), names: map.names ?? [] };
  const state: MappingsState = {
    line: 1,
    column: 0,
    source: 0,
    sourceLine: 0,
    sourceColumn: 0,
    name: 0
  };

  // One record per segment; `;` starts the next generated line, `,` only ends a segment.
  const records: LookupRecord[] = [];
  while (!reader.done()) {
    const mark = reader.peek();
    if (mark === ";" || mark === ",") {
      if (mark === ";") Object.assign(state, { line: state.line + 1, column: 0 });
      reader.skip();
      continue;
    }
    records.push(readSegment(reader, state, lookups));
  }
  return records;
}

/**
 * Compiles a source map (version 3, VLQ mappings decoded here) into the lookup file: a header, a
 * sparse index of one entry per block of 256 mappings, the blocks of fixed-width records sorted by
 * generated position, each with the strings it names.
 *
 * @param mapJson - The text of the `.map` file.
 * @returns The bytes of the lookup file.
 * @throws {Error} When the text is not a version 3 source map.
 * @example
 * const bytes = compileMap('{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}');
 */
export function compileMap(mapJson: string): Uint8Array {
  const parsed: unknown = JSON.parse(mapJson);
  if (!isRawMap(parsed)) throw new Error("not a version 3 source map");
  return writeLookup(decodeMappings(parsed), {
    sources: parsed.sources.length,
    names: parsed.names?.length ?? 0
  });
}

/**
 * The name of the minified file a map belongs to: the map's file name without `.map`.
 *
 * @param path - The map's path.
 * @returns The file name.
 */
function minifiedName(path: string): string {
  const name = path.split(/[/\\]/).at(-1) ?? path;
  return name.endsWith(".map") ? name.slice(0, -".map".length) : name;
}

/**
 * The message of a thrown value, or a fallback when it is not an Error.
 *
 * @param error - What was thrown.
 * @param fallback - The words for a throw that is not an Error.
 * @returns The reason.
 */
function reasonOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * Compiles every `*.map` under `dir` and `PUT`s each to the source-map endpoint with the build key
 * in the `authorization` header. Prints one line per file, never the key. Stops at the first map
 * that does not compile or is refused.
 *
 * @param input - The endpoint, the project, the build and the directory.
 * @param io - The seam with the file list and the `PUT`.
 * @returns The files and bytes stored, or the first failure.
 * @example
 * await uploadMaps({ endpoint: "https://analytics.kitto.studio", project: "mm7k2", build: 31, platform: "android", dir: "dist/maps", buildKey }, io);
 */
export async function uploadMaps(
  input: UploadMapsInput,
  io: UploadIo
): Promise<CliResult<{ files: number; bytes: number }>> {
  // The endpoint without a trailing slash, and the totals the run adds up.
  const base = input.endpoint.endsWith("/") ? input.endpoint.slice(0, -1) : input.endpoint;
  let files = 0;
  let bytes = 0;

  // The maps of the folder; a folder that cannot be listed is a failure to return, not a throw.
  let paths: string[];
  try {
    paths = await io.list(input.dir);
  } catch (error) {
    return { ok: false, error: `${input.dir}: ${reasonOf(error, "unreadable")}` };
  }

  for (const path of paths) {
    // Compile the map; a map that does not compile stops the run.
    const file = minifiedName(path);
    let body: Uint8Array;
    try {
      body = compileMap(await io.read(path));
    } catch (error) {
      return { ok: false, error: `${file}: ${reasonOf(error, "unreadable")}` };
    }

    // Address the PUT. The server reads the size from `content-length` before it reads the body
    // (cap of 50 MB).
    const url = `${base}/v1/sourcemaps/${encodeURIComponent(input.project)}/${input.build}/${input.platform}/${encodeURIComponent(file)}`;
    const headers = {
      authorization: `Bearer ${input.buildKey}`,
      "content-type": "application/octet-stream",
      "content-length": String(body.byteLength)
    };

    // Send it; a network failure or a refusal stops the run.
    let answer: { status: number };
    try {
      answer = await io.put(url, body, headers);
    } catch (error) {
      return { ok: false, error: `${file}: ${reasonOf(error, "unreachable")}` };
    }
    if (answer.status !== 200) {
      return { ok: false, error: `${file}: the server answered ${answer.status}` };
    }

    // Report the file and count it.
    io.print(`${file}\t${body.byteLength} bytes`);
    files += 1;
    bytes += body.byteLength;
  }

  return { ok: true, value: { files, bytes } };
}

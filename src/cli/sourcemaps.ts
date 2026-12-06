/**
 * @file The source-map compiler and the upload (contract 02 "Source maps", contract 05; build
 * stage 5). The compiled lookup file is written and read by `src/plugins/server/sourcemaps/lookup.ts`,
 * the one owner of the format.
 */
import { type LookupRecord, writeLookup } from "../plugins/server/sourcemaps/lookup";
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

/**
 * Decodes the `mappings` string: base64 VLQ segments, `,` between segments, `;` between lines.
 *
 * @param map - The map.
 * @returns One record per segment.
 * @throws {Error} On a character that is not base64.
 */
function decodeMappings(map: RawMap): LookupRecord[] {
  const { mappings } = map;
  const sources = sourceNames(map);
  const names = map.names ?? [];
  const records: LookupRecord[] = [];
  let at = 0;
  const separator = () => at >= mappings.length || mappings[at] === "," || mappings[at] === ";";
  const vlq = (): number => {
    let value = 0;
    let scale = 1;
    let digit = 32;
    while (digit & 32) {
      digit = digitOf.get(mappings[at] ?? "") ?? -1;
      if (digit < 0) throw new Error(`bad mappings character at ${at}`);
      value += (digit & 31) * scale;
      scale *= 32;
      at += 1;
    }
    return value % 2 === 1 ? -(value - 1) / 2 : value / 2;
  };
  const state = { line: 1, column: 0, source: 0, sourceLine: 0, sourceColumn: 0, name: 0 };
  while (at < mappings.length) {
    if (mappings[at] === ";" || mappings[at] === ",") {
      if (mappings[at] === ";") Object.assign(state, { line: state.line + 1, column: 0 });
      at += 1;
      continue;
    }
    state.column += vlq();
    const record: LookupRecord = {
      line: state.line,
      column: state.column,
      source: undefined,
      sourceLine: 0,
      name: undefined
    };
    if (!separator()) {
      state.source += vlq();
      state.sourceLine += vlq();
      state.sourceColumn += vlq();
      record.source = sources[state.source];
      record.sourceLine = state.sourceLine + 1;
      if (!separator()) {
        state.name += vlq();
        record.name = names[state.name];
      }
    }
    records.push(record);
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
  const base = input.endpoint.endsWith("/") ? input.endpoint.slice(0, -1) : input.endpoint;
  let files = 0;
  let bytes = 0;
  for (const path of await io.list(input.dir)) {
    const file = minifiedName(path);
    let body: Uint8Array;
    try {
      body = compileMap(await io.read(path));
    } catch (error) {
      return {
        ok: false,
        error: `${file}: ${error instanceof Error ? error.message : "unreadable"}`
      };
    }
    const url = `${base}/v1/sourcemaps/${encodeURIComponent(input.project)}/${input.build}/${input.platform}/${encodeURIComponent(file)}`;
    // The server reads the size from `content-length` before it reads the body (cap of 50 MB).
    const headers = {
      authorization: `Bearer ${input.buildKey}`,
      "content-type": "application/octet-stream",
      "content-length": String(body.byteLength)
    };
    const answer = await io.put(url, body, headers);
    if (answer.status !== 200) {
      return { ok: false, error: `${file}: the server answered ${answer.status}` };
    }
    io.print(`${file}\t${body.byteLength} bytes`);
    files += 1;
    bytes += body.byteLength;
  }
  return { ok: true, value: { files, bytes } };
}

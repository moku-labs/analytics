/**
 * @file The compiled lookup file of a source map (build stage 5): its writer, used by the compiler
 * in `src/cli/sourcemaps.ts`, and its reader, used by the sourcemaps and issues modules of the
 * server plugin. The format is owned by this package. All numbers are 32-bit little-endian:
 *
 * - a header of 32 bytes: magic `MKLU`, format version, mappings, blocks, sources, names, the
 *   offset and the length of the index;
 * - a sparse index of one 16-byte entry per block of 256 mappings: the generated line and column
 *   of the block's first mapping, the block's offset and length;
 * - the blocks: a count, fixed-width records of 20 bytes sorted by generated position (line,
 *   column, source index, source line, name index), then the block's own string table (a count,
 *   the end offset of each string, the UTF-8 bytes).
 *
 * A lookup is two reads: the header with the index, then one block. Each block carries the strings
 * its records name, so no third read for a global string table is needed.
 */

/**
 * Mappings per block of the lookup file (N14).
 *
 * @example
 * const blocks = Math.ceil(mappings / blockMappings); // 256 mappings a block
 */
export const blockMappings = 256;

/**
 * Bytes of the header; the index follows it.
 *
 * @example
 * const indexEnd = headerBytes + header.index.length;
 */
export const headerBytes = 32;

/** `MKLU` read as a little-endian 32-bit number. */
const magic = 0x55_4c_4b_4d;
const formatVersion = 1;
const indexEntryBytes = 16;
const recordBytes = 20;
/** Bytes of one 32-bit word: a count, an offset, a field of a record. */
const wordBytes = 4;

/**
 * A generated position in the minified file, 1-based line and 0-based column.
 *
 * @example
 * const at: GeneratedPosition = { line: 1, column: 199 }; // "main.js:1:200" of a stack
 */
export type GeneratedPosition = {
  /** Line, from 1. */
  line: number;
  /** Column, from 0. */
  column: number;
};

/**
 * A byte range of the lookup file, for a ranged read.
 *
 * @example
 * const range: ByteRange = { offset: 32, length: 4096 };
 */
export type ByteRange = {
  /** First byte. */
  offset: number;
  /** Bytes to read. */
  length: number;
};

/**
 * The header of a lookup file.
 *
 * @example
 * const header: LookupHeader = { version: 1, mappings: 51_200, blocks: 200, sources: 41, names: 812, index: { offset: 32, length: 3200 } };
 */
export type LookupHeader = {
  /** Format version. */
  version: number;
  /** Mappings in the file. */
  mappings: number;
  /** Blocks in the file. */
  blocks: number;
  /** Sources of the map. */
  sources: number;
  /** Names of the map. */
  names: number;
  /** Where the sparse index lies. */
  index: ByteRange;
};

/**
 * One mapping as the compiler gives it to the writer.
 *
 * @example
 * const record: LookupRecord = { line: 1, column: 199, source: "src/board.ts", sourceLine: 88, name: "flip" };
 */
export type LookupRecord = {
  /** Generated line, from 1. */
  line: number;
  /** Generated column, from 0. */
  column: number;
  /** Source file, or `undefined` for a segment with no source. */
  source: string | undefined;
  /** Source line, from 1. */
  sourceLine: number;
  /** Function name, or `undefined`. */
  name: string | undefined;
};

/**
 * A frame after the map.
 *
 * @example
 * const frame: LookupFrame = { file: "src/board.ts", line: 88, name: "flip" };
 */
export type LookupFrame = {
  /** Source file. */
  file: string;
  /** Source line, from 1. */
  line: number;
  /** Function name, or `""`. */
  name: string;
};

/**
 * The minified file and the generated position of a stack line, in the V8 form
 * `at f (https://host/game.js:1:200)` or the Safari and Firefox form `f@https://host/game.js:1:200`.
 * Stack columns are 1-based; the position's column is 0-based.
 *
 * @param raw - The stack line.
 * @returns The file name without its path, query and hash, and the position; `undefined` for a
 * line with no position (the message line of a V8 stack).
 * @example
 * positionOf("    at flip (https://g.test/assets/game.js:1:200)"); // { file: "game.js", at: { line: 1, column: 199 } }
 */
export function positionOf(raw: string): { file: string; at: GeneratedPosition } | undefined {
  const match = /([^\s()@]+):(\d+):(\d+)\)?$/.exec(raw.trim());
  if (!match) return undefined;
  const [, location = "", line = "0", column = "0"] = match;
  const file = location.split(/[?#]/)[0]?.split("/").at(-1) ?? "";
  if (file === "" || Number(column) < 1) return undefined;
  return { file, at: { line: Number(line), column: Number(column) - 1 } };
}

/**
 * Orders two generated positions.
 *
 * @param left - One position.
 * @param right - The other.
 * @returns Negative, zero or positive.
 */
function compare(left: GeneratedPosition, right: GeneratedPosition): number {
  return left.line === right.line ? left.column - right.column : left.line - right.line;
}

/**
 * Interns strings of one block: the index of a text in the block's string table, added on its
 * first use.
 *
 * @returns The strings in the order of their first use, and the function that interns a text.
 */
function createStringTable(): {
  strings: Uint8Array[];
  intern: (text: string | undefined) => number;
} {
  const strings: Uint8Array[] = [];
  const known = new Map<string, number>();
  const intern = (text: string | undefined): number => {
    if (text === undefined) return -1;
    const found = known.get(text);
    if (found !== undefined) return found;
    known.set(text, strings.length);
    strings.push(new TextEncoder().encode(text));
    return strings.length - 1;
  };
  return { strings, intern };
}

/**
 * Encodes one block: the count, the records, the block's string table.
 *
 * @param records - At most `blockMappings` records, sorted.
 * @returns The block's bytes.
 */
function encodeBlock(records: readonly LookupRecord[]): Uint8Array {
  // Intern the names of the sources and functions, in the order the records name them.
  const { strings, intern } = createStringTable();
  const fields = records.map(record => [
    record.line,
    record.column,
    intern(record.source),
    record.sourceLine,
    intern(record.name)
  ]);

  // Lay out the block: the count, the records, then the table's count, ends and bytes.
  const tableAt = wordBytes + records.length * recordBytes;
  const dataAt = tableAt + wordBytes + strings.length * wordBytes;
  const size = dataAt + strings.reduce((sum, bytes) => sum + bytes.length, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);

  // Write the count and the fixed-width records.
  view.setUint32(0, records.length, true);
  for (const [index, values] of fields.entries()) {
    for (const [field, value] of values.entries()) {
      view.setInt32(wordBytes + index * recordBytes + field * wordBytes, value, true);
    }
  }

  // Write the string table: its count, the end offset of each string, the UTF-8 bytes.
  view.setUint32(tableAt, strings.length, true);
  let end = 0;
  for (const [index, text] of strings.entries()) {
    bytes.set(text, dataAt + end);
    end += text.length;
    view.setUint32(tableAt + wordBytes + index * wordBytes, end, true);
  }
  return bytes;
}

/**
 * Writes the lookup file of a map's mappings.
 *
 * @param records - The mappings; sorted here by generated position.
 * @param counts - The map's sources and names, for the header.
 * @param counts.sources - Sources of the map.
 * @param counts.names - Names of the map.
 * @returns The file's bytes.
 * @example
 * writeLookup([{ line: 1, column: 0, source: "a.ts", sourceLine: 1, name: undefined }], { sources: 1, names: 0 });
 */
export function writeLookup(
  records: readonly LookupRecord[],
  counts: { sources: number; names: number }
): Uint8Array {
  // Sort the mappings by generated position and cut them into blocks.
  const sorted = records.toSorted(compare);
  const blocks: Uint8Array[] = [];
  for (let start = 0; start < sorted.length; start += blockMappings) {
    blocks.push(encodeBlock(sorted.slice(start, start + blockMappings)));
  }

  // Allocate the file: the header, the index, then the blocks.
  const indexLength = blocks.length * indexEntryBytes;
  const size = blocks.reduce((sum, block) => sum + block.length, headerBytes + indexLength);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);

  // Write the header: magic, version, the counts, then where the index lies.
  const header = [magic, formatVersion, sorted.length, blocks.length, counts.sources, counts.names];
  for (const [field, value] of [...header, headerBytes, indexLength].entries()) {
    view.setUint32(field * wordBytes, value, true);
  }

  // Write each index entry (first position, offset, length) and copy its block behind the index.
  let offset = headerBytes + indexLength;
  for (const [index, block] of blocks.entries()) {
    const first = sorted[index * blockMappings];
    const entry = headerBytes + index * indexEntryBytes;
    view.setUint32(entry, first?.line ?? 0, true);
    view.setUint32(entry + wordBytes, first?.column ?? 0, true);
    view.setUint32(entry + 2 * wordBytes, offset, true);
    view.setUint32(entry + 3 * wordBytes, block.length, true);
    bytes.set(block, offset);
    offset += block.length;
  }
  return bytes;
}

/**
 * Reads the header from the first bytes of a lookup file.
 *
 * @param bytes - At least the first `headerBytes` bytes of the file.
 * @returns The header.
 * @throws {Error} When the bytes are not a lookup file of this format version.
 * @example
 * parseHeader(new Uint8Array(32)); // throws: no magic
 */
export function parseHeader(bytes: Uint8Array): LookupHeader {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < headerBytes || view.getUint32(0, true) !== magic) {
    throw new Error("not a lookup file");
  }
  const version = view.getUint32(4, true);
  if (version !== formatVersion) throw new Error("unknown lookup file version");
  return {
    version,
    mappings: view.getUint32(8, true),
    blocks: view.getUint32(12, true),
    sources: view.getUint32(16, true),
    names: view.getUint32(20, true),
    index: { offset: view.getUint32(24, true), length: view.getUint32(28, true) }
  };
}

/**
 * Binary search over sorted positions: the last entry at or before a position.
 *
 * @param count - Entries to search.
 * @param positionAt - The generated position of an entry.
 * @param at - The generated position to find.
 * @returns The entry's number, or -1 before the first.
 */
function lastAtOrBefore(
  count: number,
  positionAt: (entry: number) => GeneratedPosition,
  at: GeneratedPosition
): number {
  let low = 0;
  let high = count - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (compare(positionAt(middle), at) <= 0) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/**
 * Finds the block that holds a generated position in the sparse index: the last block whose first
 * mapping is at or before it.
 *
 * @param header - The file's header.
 * @param index - The bytes of the index.
 * @param at - The generated position.
 * @returns The block's byte range, or `undefined` before the first mapping.
 * @example
 * blockRange(header, index, { line: 1, column: 0 }); // { offset: 3232, length: 6100 }
 */
export function blockRange(
  header: LookupHeader,
  index: Uint8Array,
  at: GeneratedPosition
): ByteRange | undefined {
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const positionOf = (block: number) => ({
    line: view.getUint32(block * indexEntryBytes, true),
    column: view.getUint32(block * indexEntryBytes + wordBytes, true)
  });
  const found = lastAtOrBefore(header.blocks, positionOf, at);
  if (found === -1) return undefined;
  const entry = found * indexEntryBytes;
  return {
    offset: view.getUint32(entry + 2 * wordBytes, true),
    length: view.getUint32(entry + 3 * wordBytes, true)
  };
}

/**
 * Finds the frame of a generated position inside one block: the last record at or before it on
 * the same generated line.
 *
 * @param block - The bytes of the block.
 * @param at - The generated position.
 * @returns The source file, line and name, or `undefined` when no record of the line covers it or
 * the record has no source.
 * @example
 * frameAt(block, { line: 1, column: 199 }); // { file: "src/board.ts", line: 88, name: "flip" }
 */
export function frameAt(block: Uint8Array, at: GeneratedPosition): LookupFrame | undefined {
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const count = view.getUint32(0, true);
  const field = (record: number, index: number) =>
    view.getInt32(wordBytes + record * recordBytes + index * wordBytes, true);
  const found = lastAtOrBefore(
    count,
    record => ({ line: field(record, 0), column: field(record, 1) }),
    at
  );
  if (found === -1 || field(found, 0) !== at.line || field(found, 2) < 0) return undefined;
  const tableAt = wordBytes + count * recordBytes;
  const strings = view.getUint32(tableAt, true);
  const dataAt = tableAt + wordBytes + strings * wordBytes;
  const text = (index: number): string => {
    if (index < 0) return "";
    const start =
      index === 0 ? 0 : view.getUint32(tableAt + wordBytes + (index - 1) * wordBytes, true);
    const end = view.getUint32(tableAt + wordBytes + index * wordBytes, true);
    return new TextDecoder().decode(block.subarray(dataAt + start, dataAt + end));
  };
  return { file: text(field(found, 2)), line: field(found, 3), name: text(field(found, 4)) };
}

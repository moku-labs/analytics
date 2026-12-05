/**
 * @file The reader of the compiled lookup file (build stage 5). The format is owned by this package
 * and written by `src/cli/sourcemaps.ts`: a header (magic, version, counts, offsets), a sparse index
 * of one entry per block of 256 mappings, blocks of fixed-width records sorted by generated
 * position, then the string tables. A lookup is two ranged reads: the index, then one block.
 */

/**
 * Mappings per block of the lookup file.
 *
 * @example
 * const blocks = Math.ceil(mappings / blockMappings); // 256 mappings a block
 */
export const blockMappings = 256;

/**
 * A generated position in the minified file, 1-based line and 0-based column.
 *
 * @example
 * const at: GeneratedPosition = { line: 1, column: 200 };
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
 * const range: ByteRange = { offset: 64, length: 4096 };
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
 * const header: LookupHeader = { version: 1, mappings: 51_200, blocks: 200, sources: 41, names: 812, index: { offset: 64, length: 2400 }, strings: { offset: 1_640_000, length: 30_000 } };
 */
export type LookupHeader = {
  /** Format version. */
  version: number;
  /** Mappings in the file. */
  mappings: number;
  /** Blocks in the file. */
  blocks: number;
  /** Entries of the source table. */
  sources: number;
  /** Entries of the name table. */
  names: number;
  /** Where the sparse index lies. */
  index: ByteRange;
  /** Where the string tables lie. */
  strings: ByteRange;
};

/**
 * One mapping record: the source and name as table indexes.
 *
 * @example
 * const mapping: LookupMapping = { source: 3, line: 88, name: 17 };
 */
export type LookupMapping = {
  /** Index into the source table. */
  source: number;
  /** Source line. */
  line: number;
  /** Index into the name table, or -1. */
  name: number;
};

/**
 * Reads the header from the first bytes of a lookup file.
 *
 * @param _bytes - The first bytes of the file.
 * @throws {Error} Always, until build stage 5.
 * @example
 * parseHeader(new Uint8Array(64)); // throws: no magic
 */
export function parseHeader(_bytes: Uint8Array): LookupHeader {
  throw new Error("not implemented");
}

/**
 * Finds the block that holds a generated position in the sparse index.
 *
 * @param _header - The file's header.
 * @param _index - The bytes of the index.
 * @param _at - The generated position.
 * @throws {Error} Always, until build stage 5.
 * @example
 * blockRange(header, index, { line: 0, column: 0 }); // undefined: before the first mapping
 */
export function blockRange(
  _header: LookupHeader,
  _index: Uint8Array,
  _at: GeneratedPosition
): ByteRange | undefined {
  throw new Error("not implemented");
}

/**
 * Finds the mapping of a generated position inside one block: the last record at or before it.
 *
 * @param _block - The bytes of the block.
 * @param _at - The generated position.
 * @throws {Error} Always, until build stage 5.
 * @example
 * mappingAt(block, { line: 1, column: 200 })?.line; // the source line of line 1, column 200
 */
export function mappingAt(_block: Uint8Array, _at: GeneratedPosition): LookupMapping | undefined {
  throw new Error("not implemented");
}

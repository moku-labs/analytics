/**
 * @file The sourcemaps module (build stage 5): the upload of compiled lookup files and the
 * resolution of raw frames to their source lines, cached in `frames`. Without `config.bucket` the
 * upload answers `503` `no-storage` and every frame stays unresolved, so issues are
 * `mapped: false`.
 */
import { type Storage, storagePlugin, type WorkerEnv } from "@moku-labs/worker";
import { base64url, type Platform } from "../../../protocol";
import { frameKey } from "../frames";
import { answerJson, notConfigured } from "../http";
import {
  type ByteRange,
  blockRange,
  frameAt,
  type GeneratedPosition,
  headerBytes,
  parseHeader,
  positionOf
} from "../lookup";
import { rowsOf } from "../sql";
import { warnOnce } from "../state";
import type {
  FrameAsk,
  ProjectsModule,
  Resolution,
  ServerContext,
  SourceFrame,
  SourcemapsModule
} from "../types";

const platforms: ReadonlySet<string> = new Set(["android", "ios", "web"]);

/**
 * The largest upload, in bytes (N46, from the 27.3 MB lookup file of a game of 3 070 modules). The
 * handler checks the `content-length` header before it reads a byte of the body.
 *
 * @example
 * if (Number(request.headers.get("content-length")) > sourcemapUploadCap) return answerJson(413, { error: "too-large" });
 */
export const sourcemapUploadCap = 50_000_000;

/**
 * Whether the `content-length` header names a body no larger than the cap. A missing or malformed
 * header is not: a body of unknown size is not read.
 *
 * @param request - The upload.
 * @returns Whether the declared size is within the cap.
 */
function isWithinCap(request: Request): boolean {
  const length = request.headers.get("content-length");
  return length !== null && /^\d{1,16}$/.test(length) && Number(length) <= sourcemapUploadCap;
}

/**
 * The place of an upload in its URL: `/v1/sourcemaps/{project}/{build}/{platform}/{file}`.
 *
 * @param url - The request URL.
 * @returns The four values, or `undefined` for a path that is not one.
 */
function targetOf(
  url: URL
): { project: string; build: number; platform: Platform; file: string } | undefined {
  const parts = url.pathname.split("/");
  const at = parts.indexOf("sourcemaps");
  if (at === -1 || parts.length !== at + 5) return undefined;
  const [project = "", build = "", platform = "", encoded = ""] = parts.slice(at + 1);
  let file: string;
  try {
    file = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
  if (!/^\d+$/.test(build) || !platforms.has(platform)) return undefined;
  if (file === "" || /[/\\]/.test(file) || file.startsWith(".")) return undefined;
  return { project, build: Number(build), platform: platform as Platform, file };
}

/**
 * Whether the request's `authorization: Bearer` key hashes to the project's build key hash.
 *
 * @param request - The upload.
 * @param hash - `build_key_hash` of the project row.
 * @returns Whether it does.
 */
async function keyMatches(request: Request, hash: string): Promise<boolean> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const key = new TextEncoder().encode(header.slice("Bearer ".length));
  const digest = await crypto.subtle.digest("SHA-256", key);
  return base64url(new Uint8Array(digest)) === hash;
}

/**
 * An env whose R2 bindings read one byte range. The storage plugin's `get` takes a key only, so
 * the range rides on the binding it resolves from the env.
 *
 * @param env - The request's bindings.
 * @param range - The range of the next `get`.
 * @returns The env for one ranged `get`.
 */
function rangedBindings(env: WorkerEnv, range: R2Range): WorkerEnv {
  return new Proxy(env, {
    /**
     * A binding of the env; an R2 bucket answers `get` with the range.
     *
     * @param target - The env.
     * @param name - The binding name.
     * @param receiver - The proxy.
     * @returns The binding.
     */
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value !== "object" || value === null || !("get" in value) || !("put" in value)) {
        return value;
      }
      const bucket = value as R2Bucket;
      return { get: (key: string) => bucket.get(key, { range }) };
    }
  });
}

/**
 * The header and the index of a lookup file from the start of a ranged body: reads only as far as
 * the index ends, then cancels the rest.
 *
 * @param body - The body of a read from offset 0.
 * @returns The bytes from 0 to the end of the index (fewer when the file is shorter).
 */
async function readPrefix(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let end = headerBytes;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
    if (end === headerBytes && length >= headerBytes) {
      const header = parseHeader(concat(chunks, length));
      end = header.index.offset + header.index.length;
    }
    if (length >= end) break;
  }
  await reader.cancel();
  return concat(chunks, length);
}

/**
 * Joins byte chunks.
 *
 * @param chunks - The chunks.
 * @param length - Their total length.
 * @returns One array.
 */
function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/**
 * The frame of one generated position in one lookup file: two ranged reads, the header with the
 * index, then one block.
 *
 * @param bucket - The bucket.
 * @param env - The bindings.
 * @param object - The object key.
 * @param at - The generated position.
 * @returns The frame, or `undefined`: also when a read fails or the file is broken.
 */
async function readFrame(
  bucket: Storage.StorageBucketApi,
  env: WorkerEnv,
  object: string,
  at: GeneratedPosition
): Promise<SourceFrame | undefined> {
  try {
    const head = await bucket.get(rangedBindings(env, { offset: 0 }), object);
    if (!head) return undefined;
    const prefix = await readPrefix(head.body);
    const header = parseHeader(prefix);
    const index = prefix.subarray(header.index.offset, header.index.offset + header.index.length);
    const range: ByteRange | undefined = blockRange(header, index, at);
    if (!range) return undefined;
    const block = await bucket.get(rangedBindings(env, range), object);
    if (!block) return undefined;
    return frameAt(new Uint8Array(await block.arrayBuffer()), at);
  } catch {
    return undefined;
  }
}

/** A cached frame row. */
type CachedFrame = {
  build: number;
  platform: string;
  raw: string;
  file: string | null;
  line: number | null;
  name: string | null;
};

/** A `source_maps` row of one minified file. */
type MapRow = { build: number; platform: string; file: string; object: string };

/**
 * The frame of a cached row: `NULL`s are a frame no map covers.
 *
 * @param row - The `frames` row.
 * @returns The frame, or `undefined`.
 */
function cachedFrameOf(row: CachedFrame): SourceFrame | undefined {
  if (row.file === null) return undefined;
  return { file: row.file, line: row.line ?? 0, name: row.name ?? "" };
}

/**
 * The key of one minified file of one build and platform.
 *
 * @param build - The build.
 * @param platform - The platform.
 * @param file - The minified file name.
 * @returns The key.
 */
function mapKey(build: number, platform: string, file: string): string {
  return `${build}\u001F${platform}\u001F${file}`;
}

/**
 * The stored lookup file of one raw frame and the position to read in it.
 *
 * @param objects - The object keys of the uploaded maps, by {@link mapKey}.
 * @param ask - The raw frame.
 * @returns The object and position, or `undefined` when no map covers the frame.
 */
function targetMapOf(
  objects: ReadonlyMap<string, string>,
  ask: FrameAsk
): { object: string; at: GeneratedPosition } | undefined {
  const position = positionOf(ask.raw);
  if (!position) return undefined;
  const object = objects.get(mapKey(ask.build, ask.platform, position.file));
  return object ? { object, at: position.at } : undefined;
}

/**
 * One batch read of what the database already knows about the asked frames: their cached `frames`
 * rows and the `source_maps` rows of their minified files.
 *
 * @param database - The game database.
 * @param asks - The raw frames.
 * @returns The cached frame rows and the map rows.
 */
async function readCaches(
  database: D1Database,
  asks: readonly FrameAsk[]
): Promise<{ cachedRows: CachedFrame[]; mapRows: MapRow[] }> {
  const files = asks.map(ask => [ask.build, ask.platform, positionOf(ask.raw)?.file ?? ""]);
  const [cached, maps] = await database.batch([
    database
      .prepare(
        "SELECT f.build, f.platform, f.raw, f.file, f.line, f.name FROM json_each(?1) j JOIN frames f ON f.build = j.value ->> 0 AND f.platform = j.value ->> 1 AND f.raw = j.value ->> 2"
      )
      .bind(JSON.stringify(asks.map(ask => [ask.build, ask.platform, ask.raw]))),
    database
      .prepare(
        "SELECT DISTINCT m.build, m.platform, m.file, m.object FROM json_each(?1) j JOIN source_maps m ON m.build = j.value ->> 0 AND m.platform = j.value ->> 1 AND m.file = j.value ->> 2"
      )
      .bind(JSON.stringify(files))
  ]);
  return { cachedRows: rowsOf<CachedFrame>(cached), mapRows: rowsOf<MapRow>(maps) };
}

/**
 * Builds the sourcemaps module over the storage plugin, reached with `ctx.has` and `ctx.require`
 * only when `config.bucket` is set.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The module.
 */
export function createSourcemapsApi(
  ctx: ServerContext,
  projects: ProjectsModule
): SourcemapsModule {
  const bucketOf = (): Storage.StorageBucketApi | undefined => {
    const key = ctx.config.bucket;
    if (!key || !ctx.has("storage")) return undefined;
    return ctx.require(storagePlugin).use(key);
  };

  const store = async (env: WorkerEnv, request: Request): Promise<Response> => {
    if (!isWithinCap(request)) return answerJson(413, { error: "too-large" });
    const bucket = bucketOf();
    if (!bucket) return answerJson(503, { error: "no-storage" });
    const target = targetOf(new URL(request.url));
    if (!target) return answerJson(400, { error: "bad-input" });
    const found = await projects.lookup(env, target.project);
    if (!found || found.row.status === "paused")
      return answerJson(404, { error: "unknown-project" });
    if (!(await keyMatches(request, found.row.buildKeyHash))) {
      return answerJson(401, { error: "bad-key" });
    }
    const body = new Uint8Array(await request.arrayBuffer());
    try {
      parseHeader(body);
    } catch {
      return answerJson(400, { error: "not-a-lookup-file" });
    }
    const { project, build, platform, file } = target;
    const object = `sourcemaps/${project}/${build}/${platform}/${file}.map`;
    await bucket.put(env, object, body);
    await projects
      .db(project)
      .run(
        env,
        "INSERT INTO source_maps (build, platform, file, object, bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (build, platform, file) DO UPDATE SET object = excluded.object, bytes = excluded.bytes, uploaded_at = excluded.uploaded_at",
        build,
        platform,
        file,
        object,
        body.byteLength,
        Date.now()
      );
    return answerJson(200, { stored: true, bytes: body.byteLength });
  };

  const put = async (env: WorkerEnv, request: Request): Promise<Response> => {
    if (ctx.config.shared === "") return notConfigured(ctx);
    try {
      return await store(env, request);
    } catch {
      warnOnce(ctx, "analytics:sourcemap-failed");
      return answerJson(503, { error: "unavailable" });
    }
  };

  const resolveFrames = async (
    env: WorkerEnv,
    project: string,
    asks: readonly FrameAsk[]
  ): Promise<Resolution> => {
    // Guard: without a bucket or frames nothing resolves.
    const frames = new Map<string, SourceFrame | undefined>();
    const fresh: Resolution["fresh"] = [];
    const bucket = bucketOf();
    if (!bucket || asks.length === 0) return { frames, fresh };

    // Read the cached frames and the uploaded maps of the asked files in one batch.
    const database = projects.db(project).prepare(env);
    const { cachedRows, mapRows } = await readCaches(database, asks);
    for (const row of cachedRows) frames.set(frameKey(row), cachedFrameOf(row));

    // Index the object keys of the maps by build, platform and file.
    const objects = new Map(
      mapRows.map(row => [mapKey(row.build, row.platform, row.file), row.object])
    );

    // Read the frames the cache lacks from their lookup files, in order.
    for (const ask of asks) {
      const key = frameKey(ask);
      if (frames.has(key)) continue;
      const target = targetMapOf(objects, ask);
      if (!target) continue;
      const frame = await readFrame(bucket, env, target.object, target.at);
      frames.set(key, frame);
      fresh.push({ ask, frame });
    }

    return { frames, fresh };
  };

  return { put, resolveFrames };
}

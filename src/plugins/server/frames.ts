/**
 * @file The `frames` cache the sourcemaps and issues modules share: the key of a raw frame in a
 * resolution, and the inserts of freshly read frames, so a frame is read from the bucket once.
 */
import type { FrameAsk, Resolution } from "./types";

/**
 * The key of a raw frame in a resolution.
 *
 * @param ask - The frame.
 * @returns The key.
 * @example
 * resolution.frames.get(frameKey({ build: 31, platform: "android", raw }));
 */
export function frameKey(ask: FrameAsk): string {
  return `${ask.build}\u001F${ask.platform}\u001F${ask.raw}`;
}

/**
 * The inserts of freshly read frames into the `frames` cache, so a frame is read from the bucket
 * once. A frame no map covers is cached as `NULL`s.
 *
 * @param database - The game database.
 * @param fresh - The frames read this time.
 * @returns The statements.
 * @example
 * database.batch([...cacheStatements(database, resolution.fresh), …]);
 */
export function cacheStatements(
  database: D1Database,
  fresh: Resolution["fresh"]
): D1PreparedStatement[] {
  return fresh.map(({ ask, frame }) =>
    database
      .prepare(
        "INSERT OR IGNORE INTO frames (build, platform, raw, file, line, name) VALUES (?, ?, ?, NULLIF(?, ''), NULLIF(?, 0), NULLIF(?, ''))"
      )
      .bind(
        ask.build,
        ask.platform,
        ask.raw,
        frame?.file ?? "",
        frame?.line ?? 0,
        frame?.name ?? ""
      )
  );
}

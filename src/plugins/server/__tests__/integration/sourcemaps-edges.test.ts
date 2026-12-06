/* oxlint-disable unicorn/no-null -- an unmapped frame reads SQL NULL for its file and line */
// The edges of the source-map upload and of frame resolution (stage 5): a path that is not an upload
// target, a project that may not upload, a store that fails, and lookup files that are missing,
// broken or do not cover the frame. Each of them leaves the issue unmapped and the game running.
import { describe, expect, it } from "vitest";
import { compileMap } from "../../../../cli/sourcemaps";
import { buildKey, errorRecord, fixtureMap, upload, uploadRequest } from "./errors-kit";
import { at, bench, nightsDone, packet, project, record, rows, send } from "./harness";

const base = `/v1/sourcemaps/${project}`;

/**
 * The bucket key of a lookup file of build 31 on Android.
 *
 * @param file - The name of the source file.
 * @returns The key of its lookup file.
 */
const objectOf = (file: string) => `sourcemaps/${project}/31/android/${file}.map`;

/**
 * The one stack line of an error in a bundled file.
 *
 * @param file - The bundle name.
 * @param position - The line and column in the bundle.
 * @returns The stack lines.
 */
const frameOf = (file: string, position = "1:1789") => [
  `flip (https://g.test/assets/${file}:${position})`
];

/**
 * One session start and five errors, each in another lookup file or beyond the one there is.
 *
 * @returns The records of a packet.
 */
const errors = () => [
  record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
  errorRecord("TypeError", "m-ok", frameOf("game.js")),
  errorRecord("TypeError", "m-junk", frameOf("junk.js")),
  errorRecord("TypeError", "m-gone", frameOf("gone.js")),
  errorRecord("TypeError", "m-short", frameOf("short.js")),
  errorRecord("TypeError", "m-far", frameOf("game.js", "9999:1"))
];

describe("sourcemaps upload refusals", () => {
  // Catches an object stored under a name the path chose freely: a path of another length, a bad
  // escape, a non-numeric build, an unknown platform, a hidden file or one with a separator in it
  // (it could climb out of its folder in the bucket). Each is 400 and writes no object and no row.
  it("put refuses a path that is not /v1/sourcemaps/<project>/<build>/<platform>/<file>", async () => {
    const test = await bench({ bucket: true, buildKey });
    const body = compileMap(fixtureMap);
    const putTo = (path: string) =>
      upload(
        test,
        new Request(`https://analytics.test${path}`, {
          method: "PUT",
          headers: {
            authorization: `Bearer ${buildKey}`,
            "content-length": String(body.byteLength)
          },
          body
        })
      );
    const paths = [
      `${base}/31/android`,
      `${base}/31/android/a/b.js`,
      `${base}/31/android/%E0%A4%A`,
      `${base}/x31/android/game.js`,
      `${base}/31/tv/game.js`,
      `${base}/31/android/.hidden`,
      `${base}/31/android/a%2Fb.js`,
      `${base}/31/android/a%5Cb.js`,
      `/v1/other/${project}/31/android/game.js`
    ];
    for (const path of paths) {
      expect(await putTo(path), path).toEqual({ status: 400, body: { error: "bad-input" } });
    }
    expect(await putTo(`${base}/31/android/game.js`)).toEqual({
      status: 200,
      body: { stored: true, bytes: body.byteLength }
    });
    const stored = await test.maps.list();
    expect(stored.objects.map(object => object.key)).toEqual([
      `sourcemaps/${project}/31/android/game.js.map`
    ]);
  });

  // Catches a paused project that still takes uploads (its build key would keep working after the
  // console switched it off).
  it("put refuses a paused project", async () => {
    const test = await bench({ bucket: true, buildKey, status: "paused" });
    const answer = await upload(test, uploadRequest(31, "game.js", compileMap(fixtureMap)));
    expect(answer).toEqual({ status: 404, body: { error: "unknown-project" } });
    const stored = await test.maps.list();
    expect(stored.objects).toHaveLength(0);
  });

  // Catches an app with no shared database that answers an upload with a crash, or silently
  // stores it: the console is not set up, and the answer says so.
  it("put without a shared database is 503 not-configured", async () => {
    const test = await bench({ bucket: true, buildKey });
    const off = test.newApp("");
    const response = await off.analytics.sourcemaps.put(
      test.env,
      uploadRequest(31, "game.js", compileMap(fixtureMap))
    );
    expect([response.status, await response.json()]).toEqual([503, { error: "not-configured" }]);
    const stored = await test.maps.list();
    expect(stored.objects).toHaveLength(0);
  });

  // Catches a bucket that fails (R2 is down) taking the request down with an exception, and a
  // failure nobody can see in the log.
  it("put answers 503 unavailable and logs when the bucket fails", async () => {
    const test = await bench({ bucket: true, buildKey });
    test.env.MAPS = {
      put: async () => {
        throw new Error("R2 is down");
      }
    };
    const answer = await upload(test, uploadRequest(31, "game.js", compileMap(fixtureMap)));
    expect(answer).toEqual({ status: 503, body: { error: "unavailable" } });
    test.app.log.expect().toHaveEvent("analytics:sourcemap-failed");
    expect(await rows(test.game, "SELECT * FROM source_maps")).toEqual([]);
  });
});

describe("sourcemaps frame resolution edges", () => {
  // Catches an hourly run that stops, or maps a frame to a wrong line, when its lookup file is
  // broken (junk, shorter than a header), gone from the bucket, or does not reach the frame's
  // position; and a frame that no map covered read from the bucket again every hour instead of
  // staying cached as unmapped.
  it("sourcemaps: a broken, missing or short lookup file, or a frame it does not cover, leaves the issue unmapped and is cached", async () => {
    const test = await bench({ bucket: true, buildKey });
    at("2026-12-05T10:00:00Z");
    const compiled = compileMap(fixtureMap);
    for (const file of ["game.js", "junk.js", "gone.js", "short.js"]) {
      const uploaded = await upload(test, uploadRequest(31, file, compiled));
      expect(uploaded.status).toBe(200);
    }
    await test.maps.put(objectOf("junk.js"), new Uint8Array(64));
    await test.maps.delete(objectOf("gone.js"));
    await test.maps.put(objectOf("short.js"), new Uint8Array(4));

    await send(test, packet("p-1", undefined, { records: errors() }));
    // Yesterday's night is done: the run keeps no calls for it and resolves every raw fingerprint.
    await nightsDone(test.game, "2026-12-04");
    const report = await test.app.analytics.rollup.hourly(test.env);
    expect(report.games[0]?.note).toBe("");

    const mapped = await rows(test.game, "SELECT message, mapped FROM issues ORDER BY message");
    expect(mapped).toEqual([
      { message: "m-far", mapped: 0 },
      { message: "m-gone", mapped: 0 },
      { message: "m-junk", mapped: 0 },
      { message: "m-ok", mapped: 1 },
      { message: "m-short", mapped: 0 }
    ]);
    const cached = await rows<{ raw: string; file: string | null }>(
      test.game,
      "SELECT raw, file FROM frames ORDER BY raw"
    );
    expect(cached).toHaveLength(5);
    expect(cached.filter(row => row.file === null)).toHaveLength(4);

    // The same five frames again from another packet: every one is in the cache, none is read.
    const readsBefore = test.reads.length;
    await send(test, packet("p-2", undefined, { records: errors() }));
    await test.app.analytics.rollup.hourly(test.env);
    expect(test.reads).toHaveLength(readsBefore);
    expect(await rows(test.game, "SELECT message, mapped FROM issues ORDER BY message")).toEqual(
      mapped
    );
  }, 30_000);
});

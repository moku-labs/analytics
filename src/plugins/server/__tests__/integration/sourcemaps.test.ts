/* oxlint-disable unicorn/no-null -- an unmapped issue reads SQL NULL for its file and line */
import { describe, expect, it } from "vitest";
import { compileMap, uploadMaps } from "../../../../cli/sourcemaps";
import type { UploadIo } from "../../../../cli/types";
import { buildKey, errorRecord, fixtureMap, upload, uploadRequest } from "./errors-kit";
import { at, bench, packet, project, record, rows, rowsOf, send } from "./harness";

describe("sourcemaps", () => {
  // Catches a compiler and a server that disagree on the body, an object under another key, and
  // a missing or wrong source_maps row (issues would never find the map).
  it("cli sourcemaps: a fixture map is compiled and uploaded, the put stores the object and a source_maps row", async () => {
    const test = await bench({ bucket: true, buildKey });
    at("2026-12-05T10:00:00Z");
    const io: UploadIo = {
      run: async () => ({ code: 0, stdout: "" }),
      read: async () => fixtureMap,
      write: async () => {},
      print: () => {},
      list: async () => ["dist/maps/game.js.map"],
      put: async (url, body, headers) => {
        const request = new Request(url, { method: "PUT", headers, body });
        const response = await test.app.analytics.sourcemaps.put(test.env, request);
        return { status: response.status };
      }
    };
    const compiled = compileMap(fixtureMap);
    const result = await uploadMaps(
      {
        endpoint: "https://analytics.test",
        project,
        build: 31,
        platform: "android",
        dir: "dist/maps",
        buildKey
      },
      io
    );
    expect(result).toEqual({ ok: true, value: { files: 1, bytes: compiled.byteLength } });

    const object = await test.maps.get("sourcemaps/mm7k2/31/android/game.js.map");
    expect(new Uint8Array((await object?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(compiled);
    expect(
      await rows(test.game, "SELECT build, platform, file, object, bytes FROM source_maps")
    ).toEqual([
      {
        build: 31,
        platform: "android",
        file: "game.js",
        object: "sourcemaps/mm7k2/31/android/game.js.map",
        bytes: compiled.byteLength
      }
    ]);
  });

  // Catches a put that stores for anyone who knows the project id (with a wrong key or none), one
  // that stores for a project that is not configured, and one that stores junk the reader cannot
  // use.
  it("put refuses a wrong or missing build key, an unknown project and a body that is not a lookup file", async () => {
    const test = await bench({ bucket: true, buildKey });
    const body = compileMap(fixtureMap);
    expect(await upload(test, uploadRequest(31, "game.js", body, "wrong"))).toEqual({
      status: 401,
      body: { error: "bad-key" }
    });
    const keyless = new Request(
      `https://analytics.test/v1/sourcemaps/${project}/31/android/game.js`,
      {
        method: "PUT",
        body
      }
    );
    expect(await upload(test, keyless)).toEqual({ status: 401, body: { error: "bad-key" } });
    expect(await upload(test, uploadRequest(31, "game.js", body, buildKey, "nope"))).toEqual({
      status: 404,
      body: { error: "unknown-project" }
    });
    expect(await upload(test, uploadRequest(31, "game.js", new Uint8Array(64)))).toEqual({
      status: 400,
      body: { error: "not-a-lookup-file" }
    });
    const stored = await test.maps.list();
    expect(stored.objects).toHaveLength(0);
    expect(await rows(test.game, "SELECT * FROM source_maps")).toEqual([]);
  });

  // Catches a resolution that reads the whole object (a 10 ms invocation cannot parse a map) or
  // reads it again for a frame it already resolved.
  it("sourcemaps: a frame resolves to its file and line in two ranged reads", async () => {
    const test = await bench({ bucket: true, buildKey });
    at("2026-12-05T10:00:00Z");
    const answer = await upload(test, uploadRequest(31, "game.js", compileMap(fixtureMap)));
    expect(answer.status).toBe(200);
    const records = [
      record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
      errorRecord("TypeError", "x is undefined", ["flip (https://g.test/assets/game.js:1:1789)"])
    ];
    await send(test, packet("p-1", undefined, { records }));
    await test.app.analytics.rollup.hourly(test.env);

    expect(test.reads).toHaveLength(2);
    expect(test.reads.every(read => read.range !== undefined)).toBe(true);
    expect(await rows(test.game, "SELECT file, line, frame, mapped FROM issues")).toEqual([
      { file: "src/board.ts", line: 256, frame: "board.ts:256", mapped: 1 }
    ]);
    expect(await rows(test.game, "SELECT raw, file, line, name FROM frames")).toEqual([
      {
        raw: "    at flip (https://g.test/assets/game.js:1:1789)",
        file: "src/board.ts",
        line: 256,
        name: "flip"
      }
    ]);

    const again = [
      record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
      errorRecord("TypeError", "y is undefined", ["flip (https://g.test/assets/game.js:1:1789)"])
    ];
    await send(test, packet("p-2", undefined, { records: again }));
    await test.app.analytics.rollup.hourly(test.env);
    expect(test.reads).toHaveLength(2);
    // An upload, two ingests and two hourly runs over a local D1 and R2, beside other files.
  }, 20_000);

  // Catches an app without a bucket that throws, stores rows, or groups by frames it cannot map.
  it("sourcemaps: without a bucket the upload answers 503 no-storage", async () => {
    const test = await bench({ buildKey });
    at("2026-12-05T10:00:00Z");
    const written = await rowsOf(test, async () => {
      expect(await upload(test, uploadRequest(31, "game.js", compileMap(fixtureMap)))).toEqual({
        status: 503,
        body: { error: "no-storage" }
      });
    });
    expect(written).toBe(0);
    const stored = await test.maps.list();
    expect(stored.objects).toHaveLength(0);

    const records = [
      record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
      errorRecord("TypeError", "x is undefined", ["flip (https://g.test/assets/game.js:1:1789)"])
    ];
    await send(test, packet("p-1", undefined, { records }));
    await test.app.analytics.rollup.hourly(test.env);
    expect(await rows(test.game, "SELECT mapped, file, line FROM issues")).toEqual([
      { mapped: 0, file: null, line: null }
    ]);
    expect(test.reads).toHaveLength(0);
  });
});

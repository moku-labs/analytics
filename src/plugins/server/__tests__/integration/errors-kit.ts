// Helpers of the issue and source-map tests: error records as the game sends them, the recorded
// fixture map, and the upload request of the build machine.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PacketRecord } from "../../../../protocol";
import { type Bench, project } from "./harness";

/** The fixture map, written by an encoder that is not ours (see the CLI's sourcemaps test). */
export const fixtureMap: string = readFileSync(
  fileURLToPath(new URL("../../../../cli/__tests__/fixtures/game.js.map", import.meta.url).href),
  "utf8"
);

/** The build key of the issue benches. */
export const buildKey = "bk-of-the-test-project";

/** An `error.exception` record with a V8 stack: the message line first, then the frames. */
export function errorRecord(type: string, message: string, frames: string[]): PacketRecord {
  return {
    name: "error.exception",
    t: 20,
    sev: "error",
    by: "board",
    a: {
      type,
      message,
      stack: [`${type}: ${message}`, ...frames.map(frame => `    at ${frame}`)].join("\n"),
      handled: false,
      screen: "board"
    }
  };
}

/** The upload of a compiled lookup file, as `uploadMaps` sends it. */
export function uploadRequest(
  build: number,
  file: string,
  body: Uint8Array,
  key = buildKey,
  target = project
): Request {
  return new Request(`https://analytics.test/v1/sourcemaps/${target}/${build}/android/${file}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/octet-stream",
      "content-length": String(body.byteLength)
    },
    body
  });
}

/** Sends one upload through the plugin; resolves the status and the parsed body. */
export async function upload(
  bench: Bench,
  request: Request
): Promise<{ status: number; body: unknown }> {
  const response = await bench.app.analytics.sourcemaps.put(bench.env, request);
  return { status: response.status, body: await response.json() };
}

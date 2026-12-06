import { createApp, d1Plugin } from "@moku-labs/worker";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { analyticsPlugin } from "../../../../server";
import type { Api } from "../../types";
import { interleaved } from "./calls-bench";
import { at, bench } from "./harness";
import { load, table } from "./rollup-bench";

// Type-only: the function below is never called, so no app is built. `tsc -p tsconfig.worker.json`
// fails when a worker `createApp` refuses the plugin or its config.
const consoleApp = () =>
  createApp({
    config: { name: "console", compatibilityDate: "2026-12-05" },
    plugins: [d1Plugin, analyticsPlugin],
    pluginConfigs: {
      d1: { console: { name: "console", binding: "DB_CONSOLE" } },
      analytics: { shared: "console", projects: { mm7k2: { database: "console" } } }
    }
  });

const metricsSql = "SELECT * FROM metrics ORDER BY day, metric, version, platform, k1, k2";

afterEach(() => {
  vi.useRealTimers();
});

describe("server plugin in a worker app", () => {
  it("is accepted by createApp of @moku-labs/worker and gives the Api on app.analytics", () => {
    expectTypeOf<ReturnType<typeof consoleApp>["analytics"]>().toEqualTypeOf<Api>();
  });

  // Catches a broken watermark: a second run over the same packets, or a run that read the same
  // watermark as another before either wrote, adds the packets again.
  it("rollup.hourly twice over the same packets changes the metrics once", async () => {
    const once = await bench();
    await load(once.game, "day");
    at("2026-12-05T03:17:00Z");
    await once.app.analytics.rollup.hourly(once.env);
    const expected = await table(once.game, metricsSql);
    expect(expected.length).toBeGreaterThan(0);

    // One run after the other.
    const twice = await bench();
    await load(twice.game, "day");
    await twice.app.analytics.rollup.hourly(twice.env);
    await twice.app.analytics.rollup.hourly(twice.env);
    expect(await table(twice.game, metricsSql)).toEqual(expected);

    // Two runs that both read the watermark before either batch runs.
    const raced = await bench();
    await load(raced.game, "day");
    const game = interleaved(raced.env.DB_GAME as D1Database, {
      waitFor: /AS mark/,
      hold: /INSERT INTO metrics/,
      parties: 2
    });
    const env = { ...raced.env, DB_GAME: game };
    await Promise.all([
      raced.app.analytics.rollup.hourly(env),
      raced.newApp().analytics.rollup.hourly(env)
    ]);
    expect(await table(raced.game, metricsSql)).toEqual(expected);
  });

  it.todo("every read route answers its shape, checks the role and writes an audit row (stage 6)");
});

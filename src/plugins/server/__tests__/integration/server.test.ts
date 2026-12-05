import { createApp, d1Plugin } from "@moku-labs/worker";
import { describe, expectTypeOf, it } from "vitest";
import { analyticsPlugin } from "../../../../server";
import type { Api } from "../../types";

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

describe("server plugin in a worker app", () => {
  it("is accepted by createApp of @moku-labs/worker and gives the Api on app.analytics", () => {
    expectTypeOf<ReturnType<typeof consoleApp>["analytics"]>().toEqualTypeOf<Api>();
  });

  it.todo("row accounting on a local D1: 2 rows a packet, 0 for a repeat or a refusal (stage 2)");
  it.todo("each refusal of contract 02 with its code, in order (stage 2)");
  it.todo("a D1 that throws answers 200 counted and the handler does not throw (stage 2)");
  it.todo("rollup.hourly twice over the same packets changes the metrics once (stage 4)");
  it.todo("every read route answers its shape, checks the role and writes an audit row (stage 6)");
});

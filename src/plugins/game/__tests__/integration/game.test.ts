import { createApp } from "@moku-labs/game";
import { describe, expect, expectTypeOf, it } from "vitest";
import { analyticsPlugin } from "../../index";
import type { Api } from "../../types";

/**
 * Builds a game app of the engine with the plugin. Typed here, called only by the runtime test.
 */
const makeApp = () => createApp({ plugins: [analyticsPlugin] });

describe("game plugin in an app of the engine", () => {
  it("is accepted by createApp and lands on app.analytics with the plugin's Api", () => {
    expectTypeOf<ReturnType<typeof makeApp>["analytics"]>().toEqualTypeOf<Api>();
  });

  // Hard rule 1 holds in every build state: no method of the skeleton throws.
  it("lets every method of app.analytics be called without a throw", () => {
    const app = makeApp();

    expect(() => {
      app.analytics.track({ name: "album.packOpened", fields: { fresh: true } });
      app.analytics.flush();
      app.analytics.receipts.check({
        store: "apple",
        product: "crystals.small",
        purchase: "2000000123",
        proof: "proof"
      });
    }).not.toThrow();
    const status = app.analytics.status();
    expect(status).toMatchObject({ collecting: false, fuse: false, queued: 0, dropped: 0 });
    expect(status.player).toBeNull();
    expect(app.analytics.support.mailto()).toBe("");
  });

  it.todo("a full headless session sends packets that checkPacket accepts with verdict ok");
  it.todo(
    "the chaos run: throws, stalls, full and jumps leave the game's committed save unchanged"
  );
  it.todo("nothing is sent and no fetch is called before the first flow:rest");
  it.todo("a fast walk records nothing (D9)");
  it.todo('with project "" the plugin registers nothing');
});

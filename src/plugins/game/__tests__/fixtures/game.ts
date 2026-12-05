/**
 * @file A small game for the integration tests: a rest node `home`, a node that starts the track
 * effect, a shop edge `shop/buyDeal` that spends 25 crystals, a node that toggles the analytics
 * switch of the save, and a node that throws. The game lists the plugin under `headless.plugins`.
 */
import { defineGame, type } from "@moku-labs/game";
import { defineGameApp } from "@moku-labs/game/app";
import { trackOf } from "../../effect";
import { analyticsPlugin } from "../../index";
import type { Config } from "../../types";
import { schema } from "./scope";

/** The saved player of the fixture. */
export type TestPlayer = {
  wallet: { crystals: number };
  settings: { analytics: boolean };
  tutorial: { step: string };
};

const { defineNode, defineFlow } = defineGame<{
  player: TestPlayer;
  session: Record<string, never>;
  assets: string;
  strings: Record<string, never>;
}>();

const track = trackOf(schema);

const home = defineNode({
  outcomes: { open: type(), buy: type(), toggle: type(), crash: type(), learn: type() },
  rest: true,
  checkpoint: true
});

const open = defineNode({
  outcomes: { done: type() },
  run: ({ fx, out }) => {
    fx.start(track("album.packOpened", { rarity: "rare", fresh: true }));
    return out.done();
  }
});

const shop = defineNode({
  outcomes: { buyDeal: type() },
  run: ({ player, out }) => {
    player.wallet.crystals -= 25;
    return out.buyDeal();
  }
});

const toggle = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.settings.analytics = !player.settings.analytics;
    return out.done();
  }
});

const learn = defineNode({
  outcomes: { done: type() },
  run: ({ player, out }) => {
    player.tutorial.step = "talk";
    return out.done();
  }
});

const crash = defineNode({
  outcomes: { done: type() },
  run: () => {
    throw new Error("A node of the game failed.");
  }
});

const mainFlow = defineFlow("main", {
  nodes: { home, open, shop, toggle, learn, crash },
  start: "home",
  edges: {
    home: { open: "open", buy: "shop", toggle: "toggle", crash: "crash", learn: "learn" },
    open: { done: "home" },
    shop: { buyDeal: "home" },
    toggle: { done: "home" },
    learn: { done: "home" },
    crash: { done: "home" }
  }
});

/** The starting player: 100 crystals, analytics on. */
export const startingPlayer: TestPlayer = {
  wallet: { crystals: 100 },
  settings: { analytics: true },
  tutorial: { step: "" }
};

/**
 * Makes the fixture game. Each call is a fresh game.
 *
 * @param analytics - The plugin config, or `undefined` for a game without the plugin.
 * @returns The game.
 */
export function testGame(analytics: Partial<Config> | undefined) {
  const plugins = analytics === undefined ? [] : [analyticsPlugin];
  return defineGameApp({
    flow: mainFlow,
    safeNode: "home",
    player: startingPlayer,
    session: {},
    features: [],
    plugins,
    headless: { features: [], plugins },
    pluginConfigs: { log: { mode: "test" }, ...(analytics ? { analytics } : {}) }
  });
}

/**
 * @file A small game for the integration tests: a rest node `home`, a node that starts the track
 * effect, a shop edge `shop/buyDeal` that spends 25 crystals, a node that toggles the analytics
 * switch of the save, and a node that throws. The game lists the plugin under `headless.plugins`.
 */
import { createPlugin, defineGame, type } from "@moku-labs/game";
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

/** The events of the plugin a listener of the game heard, in order. */
export type Heard = {
  name: "analytics:time" | "analytics:receipt" | "analytics:forgotten";
  payload: unknown;
}[];

/**
 * A plugin of the game that listens to the three events of the analytics plugin, as the game's
 * purchases plugin, its clock and its settings screen would.
 *
 * @param heard - Where it writes what it hears.
 * @returns The plugin.
 */
const listenerOf = (heard: Heard) =>
  createPlugin("listener", {
    depends: [analyticsPlugin],
    hooks: () => ({
      "analytics:time": payload => {
        heard.push({ name: "analytics:time", payload });
      },
      "analytics:receipt": payload => {
        heard.push({ name: "analytics:receipt", payload });
      },
      "analytics:forgotten": payload => {
        heard.push({ name: "analytics:forgotten", payload });
      }
    })
  });

/**
 * Makes the fixture game. Each call is a fresh game.
 *
 * @param analytics - The plugin config, or `undefined` for a game without the plugin.
 * @param heard - Where a listener plugin of the game writes the events it hears; none without it.
 * @returns The game.
 */
export function testGame(analytics: Partial<Config> | undefined, heard?: Heard) {
  const plugins =
    analytics === undefined ? [] : heard ? [analyticsPlugin, listenerOf(heard)] : [analyticsPlugin];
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

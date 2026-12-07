import { defineConfig } from "tsdown";

const shared = { dts: true, sourcemap: false, tsconfig: "tsconfig.build.json" } as const;
const external = [/^@moku-labs\//, "pixi.js", /^node:/];

export default defineConfig([
  { ...shared, entry: { index: "src/index.ts" }, format: ["esm", "cjs"], clean: true },
  {
    ...shared,
    entry: { game: "src/game.ts", server: "src/server.ts", cli: "src/cli.ts" },
    format: ["esm", "cjs"],
    clean: false,
    external
  },
  { ...shared, entry: { bin: "src/bin.ts" }, format: ["esm"], clean: false, external }
]);

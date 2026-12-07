/**
 * @file Where the package's migration files are on disk: node-side only, so a script of the host
 * (the console) needs no hard-coded path. The `./server` entry runs in a Worker and holds no
 * file-system path.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The absolute folders of the package's migration files.
 *
 * @example
 * const folders: MigrationFolders = { shared: "/app/node_modules/@moku-labs/analytics/migrations/shared", game: "/app/node_modules/@moku-labs/analytics/migrations/game" };
 */
export type MigrationFolders = {
  /** The folder of the shared database's migrations. */
  shared: string;
  /** The folder of a game database's migrations. */
  game: string;
};

/**
 * The root of the package: the nearest folder above this module that holds both a `package.json`
 * and `migrations/shared`, so a host that bundles this helper into its own script is not taken for
 * the package. The module sits in `src/cli/` from source and in `dist/` when built, so a fixed
 * number of steps up would be right for only one of them.
 *
 * @param from - The folder to start from.
 * @returns The package root.
 * @throws {Error} When no such folder is found up to the filesystem root.
 */
function packageRoot(from: string): string {
  let folder = from;
  while (
    !(
      existsSync(path.join(folder, "package.json")) &&
      existsSync(path.join(folder, "migrations", "shared"))
    )
  ) {
    const parent = path.dirname(folder);
    if (parent === folder) {
      throw new Error(
        "moku-analytics: the package's migrations folder was not found.\n  Install @moku-labs/analytics unbundled, or pass the folder yourself."
      );
    }
    folder = parent;
  }
  return folder;
}

/**
 * The absolute folders of the migrations the package ships, right from the source, from `dist/`
 * in ESM and from `dist/` in CJS.
 *
 * @returns The shared and the game folder.
 * @throws {Error} When the package's migrations folder is not found above the module (a bundled or broken install).
 * @example
 * import { migrationsFolders } from "@moku-labs/analytics/cli";
 * const { shared, game } = migrationsFolders();
 * await run("wrangler", ["d1", "execute", "console", "--file", `${shared}/0001_init.sql`]);
 */
export function migrationsFolders(): MigrationFolders {
  const root = packageRoot(path.dirname(fileURLToPath(import.meta.url)));
  return {
    shared: path.join(root, "migrations", "shared"),
    game: path.join(root, "migrations", "game")
  };
}

# @moku-labs/analytics

Telemetry, errors with context, sessions, logs, a server clock and purchase-receipt checks for games
on `@moku-labs/game`, with a Cloudflare server plugin for `@moku-labs/worker`. The game side collects
and sends; the server side accepts packets, keeps them in a D1 database per game, turns them into
metric tables and gives a console its data through a read API.

## Install

```sh
bun add @moku-labs/analytics
```

Peer dependencies:

| Package | Needed |
|---|---|
| `@moku-labs/common` (`>=0.3.11`) | Required. |
| `@moku-labs/game` (`>=0.15.0`) | Optional: only for the game plugin. |
| `@moku-labs/worker` (`>=0.20.11`) | Optional: only for the server plugin. |

A game pulls no server code and a server pulls no engine.

## Entries

| Entry | Holds | Runs in |
|---|---|---|
| `@moku-labs/analytics` | `defineSchema`, the packet and record types, and the pure checks. Runtime-free | game and server |
| `@moku-labs/analytics/game` | `analyticsPlugin`, `trackOf`, `chaos` | the game |
| `@moku-labs/analytics/server` | `analyticsPlugin`, `gameEndpoints`, `readEndpoints`, `scheduledEndpoints`, `crons` | the console worker |
| `@moku-labs/analytics/cli` | node-only helpers: `createProject`, `listProjects`, `deleteProject`, `registerSchema`, `compileMap`, `uploadMaps`, `printFields`, `migrationsFolders` (the absolute `shared` and `game` migration folders of the installed package) | scripts and the game's build |
| bin `moku-analytics` | `--help`, `fields`, `sourcemaps upload`, `project create`, `project list`, `project delete`, `project apps`, `schema register` | a terminal |

Run `moku-analytics --help` (or `-h`, or `help`) to print its usage and exit 0; an unknown command prints it and exits 1.

## Game side

Describe what the game collects once, in a schema, then add the plugin to the game's app. A name or
field the schema does not know is dropped and counted.

```ts
import { createApp } from "@moku-labs/game";
import { defineSchema } from "@moku-labs/analytics";
import { analyticsPlugin, trackOf } from "@moku-labs/analytics/game";

export const schema = defineSchema({
  version: "1-0-0",
  economy: { crystals: ["wallet", "crystals"] },
  events: { "album.packOpened": { rarity: ["common", "rare"], fresh: "boolean" } }
});

createApp({
  plugins: [analyticsPlugin],
  pluginConfigs: {
    analytics: { project: "mm", endpoint: "https://…", key: "…", timeKey: "…", schema }
  }
});

// Later, anywhere that can reach the plugin:
const track = trackOf(schema);
ctx.require(analyticsPlugin).track(track.record("album.packOpened", { rarity: "rare", fresh: true }));
```

`project: ""` switches the plugin off. The API is `track`, `flush`, `status`, `receipts.check`,
`support.mailto` and `forget`. The config keys, sessions, sending, logs, the error context, consent,
the server time, receipts and forgetting a player are in
[the game plugin README](src/plugins/game/README.md).

A session's length is its time in the foreground: `session.end` carries `seconds`, also the late end
of a session the system killed in the background, and the late end carries `ago`, the seconds since
that session was last alive. A packet carries `sentAfter`, the seconds from the session start to its
packing, and `held`, the seconds it waited on the phone before the send, so the server can work out
when each record happened, the end of a killed session included. A log warning or error the schema
does not know is `log.unknown` with the name of its event (never its data), at most 5 of one event a
session.

`session.start` and `session.end` can carry `state`, a short text the game's own function builds
(level, step, live events): on the start where the player is, on the end where the player was at the
session's last background, also on the late end of a session the system killed there; the package
checks it and does not read it. A packet carries `from.commit`, the short hash of the commit the
build was made from, when the game gives it. The privacy list (`moku-analytics fields`) grows by
three rows for them: a game that pasted the list into its privacy policy or a store form re-runs it.

## Server side

The server plugin is a plugin of a `@moku-labs/worker` app. The endpoint lists give it the game
routes, the console's read routes and the scheduled runs.

```ts
import { createApp, d1Plugin, endpoint } from "@moku-labs/worker";
import {
  analyticsPlugin,
  gameEndpoints,
  readEndpoints,
  scheduledEndpoints
} from "@moku-labs/analytics/server";

export const server = createApp({
  plugins: [d1Plugin, analyticsPlugin],
  pluginConfigs: {
    d1: { console: { name: "console", binding: "DB_CONSOLE" }, mm: { name: "mm", binding: "DB_MM" } },
    analytics: { shared: "console", projects: { mm7k2: { database: "mm" } } },
    server: {
      endpoints: [...gameEndpoints(), ...readEndpoints(endpoint.new(accessGuard)), ...scheduledEndpoints()]
    }
  }
});
```

`accessGuard` is the console's own guard. `crons` holds the strings of the scheduled runs, for the
deploy triggers. The config, the API, source maps, receipts and the forget endpoint are in
[the server plugin README](src/plugins/server/README.md).

The databases are made by the migration files of the package: `migrations/shared` for the console's
database, `migrations/game` for each game's (`0001_init.sql`, then `0002_honest_ends.sql`). A
version that adds a file needs it applied to every live game database before its worker serves.

A session whose end is not known (`abnormal`) is not a crash, and no client can report a crash yet.
So the read API gives no crash number: it leaves the value out or answers `null`, and names it in
`unmeasured`. `analytics: { crashesMeasured: true }` turns the numbers on, for a deployment whose
games report the status `crashed`.

## Design rules

1. The game matters more than analytics. No call throws, nothing waits on the network, and a failure
   loses data and never hurts the game.
2. Protection from spam and replays, with rate limits at every layer.
3. Costs stay capped. When a limit is hit, analytics stops and the game keeps working.

## Privacy

- An error record carries the game state at that moment, trimmed. A key containing `playerId`,
  `transactionId`, `token`, `proof`, `receipt`, `email`, `password` or `purchase`, and any string
  containing the player's analytics id, are never sent.
- A game can list more paths to leave out with `schema.context.exclude`.
- A log entry the schema does not know sends only the name of its event, 1 to 64 characters of
  `[A-Za-z0-9_ :.,-]`, and never its data; the server drops a name with other characters or the
  player's analytics id.
- A purchase proof is sent to the server and then forgotten: it is not stored and not logged.
- The Google receipt check reads its service account from the secret `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`.
  Nothing of the secret or of a token is logged or stored.
- The country of a player is taken by the server from Cloudflare, by the request's IP address (with
  a VPN it is the VPN's country). The phone's language region (`from.region`) is not stored as
  country; the phone language stays in `packets.locale`. The address itself is not stored.
- The player's analytics switch lives in the game's save. `forget()` is the "Delete my data" button.

## License

MIT. See [LICENSE](LICENSE).

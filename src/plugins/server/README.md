# Server plugin (`@moku-labs/analytics/server`, plugin name `analytics`)

Very Complex tier. The server half of Moku Analytics as a plugin of a `@moku-labs/worker` app: it
accepts packets from games, keeps one row per packet in a D1 database per game, turns packets into
metric tables on a schedule, groups errors into issues, signs the server time, checks purchase
receipts, and gives the console data through a read API with roles and an audit log. It emits no
events and has no `onStart` or `onStop`: bindings arrive with each call as `env`.

**Status: skeleton.** Every file exists with its final types and signatures; every method throws
"not implemented" and every endpoint list is empty until its build stage (see the change's
`stages.md`).

## Wiring

```ts
import { createApp, d1Plugin, endpoint } from "@moku-labs/worker";
import { analyticsPlugin, crons, gameEndpoints, readEndpoints, scheduledEndpoints } from "@moku-labs/analytics/server";

export const server = createApp({
  plugins: [d1Plugin, analyticsPlugin],
  pluginConfigs: {
    d1: { console: { name: "console", binding: "DB_CONSOLE" }, mm: { name: "mm", binding: "DB_MM" } },
    analytics: { shared: "console", projects: { mm7k2: { database: "mm" } } },
    server: { endpoints: [...gameEndpoints(), ...readEndpoints(endpoint.new(accessGuard)), ...scheduledEndpoints()] }
  }
});
```

`crons` are the strings of the two scheduled runs, for the deploy triggers.

Source maps need `storagePlugin` of `@moku-labs/worker` with an R2 bucket, and `analytics.bucket`
set to its key (for example `storage: { maps: { name: "maps", binding: "MAPS" } }` and
`bucket: "maps"`). Without them the upload answers `503` `no-storage` and every issue is grouped
unmapped, by type and message.

## Modules

| Folder | Holds | Stage |
|---|---|---|
| `projects/` | the cached project row and each game's database | 2, 6 |
| `ingest/` | `accept`, the refusal layers, the answers | 2 |
| `store/` | where packet bodies live (decision D11) | 2 |
| `players/` | player rows, unique counts, export and delete by id | 2, 4, 5, 6 |
| `budget/` | the budget step and the `control` of an answer | 2 |
| `time/` | the signed server time | 2 |
| `retention/` | deletion by term and by size | 2, 5 |
| `rollup/` | the hourly and the daily run | 2, 4, 5 |
| `audit/` | the audit log | 4, 6 |
| `read/` | the read API, its role table and the under-5 rule | 4, 6 |
| `issues/` | grouping errors into issues | 5 |
| `sourcemaps/` | the upload and the lookup-file reader | 5 |
| `receipts/` | the Apple and Google checks | 7 |

The specification is `.planning/specs/02-server.md` as changed by `.planning/specs/04-players.md`.

# Server plugin (`@moku-labs/analytics/server`, plugin name `analytics`)

Very Complex tier. The server half of Moku Analytics as a plugin of a `@moku-labs/worker` app: it
accepts packets from games, keeps one row per packet in a D1 database per game, turns packets into
metric tables on a schedule, groups errors into issues, signs the server time, checks purchase
receipts, and gives the console data through a read API with roles and an audit log. It emits no
events and has no `onStart` or `onStop`: bindings arrive with each call as `env`.

**Status: built through stage 7**, except the Google receipt check (see "Receipts"). The forget
endpoint and its cron come with stage 8 (see the change's `stages.md`).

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
| `receipts/` | the receipt check, the Apple check, the Google check | 7 |

## Receipts

`POST /v1/receipt/{project}?sig=…` with `{ store, product, proof }`. The layers come in the order
of contract 02 (`413`, `404`, `401`, `429`, `400`), then the day's `limits.receipts` (checks counted
in `receipts.<verdict>` of `counters`), then the store, then one write: a new purchase is `valid`,
a second check of it `duplicate`. The key of a row is the SHA-256 of the store's purchase id; the
proof is never stored or logged, and nothing on the server reads the player's analytics switch.
Past the day's budget, for a store that throws or does not answer in `limits.requestMs`, and for a
purchase dated more than 30 days back (the date of the store's verified answer, never the game's
body), the answer is `unverified`; the last two kinds of check stop at the budget or at the date and
write nothing. A `receipts` row is deleted by the nightly run 30 days after its purchase day, last
of the one tenth of the budget that players and issues share.

`apple.ts` verifies the signed transaction against the chain it carries, the root pinned to Apple
Root CA - G3. It does not read the certificates' dates and does not compare the bundle id or the
product of the transaction. `google.ts` is not built: the check needs the application's package
name, which no spec names, so every Google proof is `unverified`.

The specification is `.planning/specs/02-server.md` as changed by `.planning/specs/04-players.md`.

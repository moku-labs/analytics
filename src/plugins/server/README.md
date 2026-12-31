# Server plugin (`@moku-labs/analytics/server`, plugin name `analytics`)

Very Complex tier. The server half of Moku Analytics as a plugin of a `@moku-labs/worker` app: it
accepts packets from games, keeps one row per packet in a D1 database per game, turns packets into
metric tables on a schedule, groups errors into issues, signs the server time, checks purchase
receipts, and gives the console data through a read API with roles and an audit log. It emits no
events and has no `onStart` or `onStop`: bindings arrive with each call as `env`.

**Status: built through stage 8.** The Google receipt check is built and not yet tried against the
live Play Developer API (see "Receipts"). Stage 8 adds the forget endpoint and its 5-minute cron
(see "Forget").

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

`crons` are the strings of the three scheduled runs (hourly, daily, forget every 5 minutes), for
the deploy triggers.

Source maps need `storagePlugin` of `@moku-labs/worker` with an R2 bucket, and `analytics.bucket`
set to its key (for example `storage: { maps: { name: "maps", binding: "MAPS" } }` and
`bucket: "maps"`). Without them the upload answers `503` `no-storage` and every issue is grouped
unmapped, by type and message.

## Config

Set it through `pluginConfigs: { analytics: { ... } }`. What a person changes without a deploy
(control, budget, retention, keys, schemas) lives in the shared `projects` row, not here; so do
the app identifiers a receipt check accepts (`apps`, set when the game is created, changed later with `moku-analytics project apps`).

| Key | Type | Default | Meaning |
|---|---|---|---|
| `shared` | `string` | `""` | Key of the d1 instance that is the shared database. Empty: every method answers `503` `not-configured`. |
| `bucket` | `string` | `""` | Key of the storage (R2) instance. Empty: no source maps, no archive. |
| `rateLimit` | `string` | `""` | Name of a Workers rate-limit binding (layer 2). Empty: the check is skipped. |
| `projects` | `Record<string, { database: string }>` | `{}` | Project id -> the key of that game's d1 instance. |
| `subrequests` | `number` | `50` | D1 and R2 calls one invocation may make: the Workers Free plan's 50; a Paid deployment sets its figure (10 000). Every scheduled run, `forget.run` and `projects.run` stay under it. |
| `crashesMeasured` | `boolean` | `false` | Whether a game of this deployment can report a session that ended `crashed`. No client can today, so the read API gives no crash number ("Crash numbers" below). A deployment turns it on when its games' native shell reports crashes. |

A project row is cached in the isolate for 60 s, and so is a configured project with no row: a
project the CLI creates is seen by a running isolate at most 60 seconds later. A D1 failure is not
remembered.

## Migrations

`migrations/game` of the package holds the files of a game's database, applied in order; every
statement can run again, because `project create --local` applies all of them on each run.

| File | Adds |
|---|---|
| `0001_init.sql` | Every table of the first release. |
| `0002_honest_ends.sql` | `funnel_steps` and its scratch table `funnel_steps_work` (the funnel with `real`, the players of real versions), and a copy of the rows of `funnel_players` with `real` = `behind`. |

Apply `0002_honest_ends.sql` to every live game database before the worker that needs it: the deploy
of `@moku-labs/worker` applies the pending files only after the worker is live. Until it is applied
the read of `progress.cohort` fails, and so do the nightly funnel and the whole nightly batch of
deletes by term: no table is cut to its term, not the funnel's alone (the packets go in a batch
before it). A night whose funnel failed is not marked as done, so it is repeated every hour. Ingest
does not touch the new tables. An older worker ignores them and can be put back: `funnel_players`
and `funnel_work` stay, and this version neither reads, writes nor cleans them.

## Country

`country` (in `packets`, `players`, `player_days` and, through them, `metrics_detail`) is the
country Cloudflare gives for the request's IP address, read at ingest from `request.cf.country`;
with a VPN it is the VPN's country. Only two capital letters count; Cloudflare's `XX` (unknown),
Tor's `T1`, a malformed value and a request with no `cf` (a non-Cloudflare runtime, a test) give
`""`. It never falls back to the packet's `from.region`, which is the region of the phone's
language setting and is not stored as country; the phone language stays in `packets.locale`. Rows
stored before this rule keep the language region. The address itself is not stored; it is also
the key of the rate limit.

## API

`app.analytics` in the console's worker app, `ctx.require(analyticsPlugin)` inside an endpoint:

- `ingest.accept(env, exec, request)`: accepts one packet from a game.
- `forget.accept(env, exec, request)`: takes a game's request to delete its player's data;
  `forget.run(env)` is the scheduled sweep.
- `time.answer(env, request)`: answers the signed server time for a nonce.
- `rollup.hourly(env)`, `rollup.daily(env)`: the scheduled runs that turn packets into metric
  tables. Both take the games from a rotating start, stop under `subrequests` calls and 20 s, and
  report the games they did not reach in `left`; a game the budget stopped has the note `"calls"`
  or `"time"`. The daily run writes the `night` and `retention` markers of each game; from 04:00
  UTC the hourly run finishes a night a daily run left. The hourly work of one game takes 3 calls,
  so on the Free plan's 50 one deployment serves at most 10 games; past that the hourly run reports
  `left > 0` every hour and nights finish late.
- `sourcemaps.put(env, request)`: stores one compiled source-map lookup file.
- `receipts.check(env, request)`: checks one purchase receipt with its store.
- `read`: the read API of the console, by group: `projects`, `metrics`, `sessions`, `quality`,
  `issues`, `records`, `players`. Each method takes `(env, actor, input)`, checks the role and the
  input, and answers a `ReadResult`. The `records` group is `search`, `session` (one whole packet)
  and `get` (one record by its address, "One record by its address" below).
- `read.projects.run(env, actor, { project, kinds })` (`POST /v1/read/projects/{project}/run`,
  admin only, audited with `{ kinds, done }`): runs one to four kinds of scheduled work
  (`"hourly"`, `"daily"`, `"retention"`, `"forget"`) for that game now, in the order given, past
  the day's delete shares (what it does is still counted). It answers
  `{ done, kind, calls, rows, note? }`; `done: false` means "call again with the same body", which
  skips the kinds already done. Repeated hand runs can use up the account's D1 allowance of the
  day: that is the admin's choice.
- `audit`: `record(env, actor, method, project, detail)` writes one audit row and never throws;
  `list(env, actor, input)` pages the log, admin only.

## Read answers

### Crash numbers

A crash is a session that ended `crashed`, and nothing else: an `abnormal` end, whose cause is not
known, sets no crash mark and makes no crash cell. `sessions.health` counts it in `status` under its
own name. While `config.crashesMeasured` is `false` a crash number would say "none" of something
nobody counted, so the answers leave without it and name what they do not measure in
`unmeasured: string[]`. With `true` the key is absent everywhere and the numbers are given.

| Answer | While not measured |
|---|---|
| `sessions.health` | No `crashFree` on a row; `crashedPlayers` and `crashFreePlayers` are `null` where the row has them; `status` unchanged. `unmeasured` is `["crashFree", "crashedPlayers", "crashFreePlayers", "status.crashed"]`. |
| `metrics.query` of `players.crashed`, `sessions.crashDevice`, `sessions.crashRam`, `sessions.crashScreen` | `rows: []`, `unmeasured` holds the metric's name; `detail` and `estimated` as counted. |
| `players.unique` with `filters.crashed` | One row `{ players: null, playersWhy: "filter" }`, or `rows: []` with `by`; `unmeasured: ["crashed"]`. The game database is not read. |
| the card of `projects.list` | `crashFreePlayers: null`, `unmeasured: ["crashFreePlayers"]`. |
| `players.get`, `players.export` | `crashed` is `false` on every day of `days` and `calendar`, `unmeasured: ["crashed"]`, on every call. |

### The days an answer covers

`metrics.query` and `sessions.health` carry `detail`: `through` is the last day whose detail (the
cells by country and install week) is written, `folded` the days of the range written without
country and install week, `missing` the days of the range that have packets, lie before `through`
and were never written. Only the night of the day before is ever tried again, so a missed day stays
missed. A day after `through` is in neither list: its night may still run. For `players.retention`
`missing` also names such days after the range, up to 30 days after the Sunday of its last week,
because its players return there. For `dist.*` every day not counted is in `folded`, and `missing` is
`[]`.

### Retention

`metrics.query` of `players.retention` gives one row per install week and day N (1, 3, 7, 14, 30):

- `cohort` and `returned` hold the same people under any filter: a return is filed by the version,
  platform and country the player started with, not by those of the day it happened on. Cells written
  before `0002_honest_ends.sql` keep the values of the return, so under a version filter such a week
  may show 0 for its start version.
- A week nobody returned from on day N has `returned: 0` and `sessions: 0` once that day is counted
  for the whole cohort: every day from N days after the week's first new player to N days after its
  last is at or before `through`, and none was missed or folded. No row means "not known". A hidden
  cohort hides its zeros too.

### The build of a record

A `records.search` row and a `players.history` row carry two keys of their packet, read from its
stored body (`from.build` and `from.commit`), so no column, no migration and no further D1 call is
behind them:

| Key | Meaning |
|---|---|
| `build` | The packet's `from.build`, a whole number; `0` when the game set none. |
| `commit` | The short hash of the commit the build was made from, as sent: 7 lowercase hex characters, `-dirty` after them for a build from a changed tree. `null` for a packet stored without one (a client before contract 0.12.0, a dev page). Plain text: the commit may not exist on GitHub. |

The `sample` of `issues.get` is `{ record, trail, build, commit }`, the two keys being those of the
sample's packet. `records.session` and `players.export` return the stored packet whole, so
`from.commit` is there when it was sent and absent when it was not.

### The time of a record

A `records.search` row carries, beside the record:

| Key | Meaning |
|---|---|
| `receivedAt` | Server time the packet was received, ms (`packets.received_at`). |
| `sentAfter` | The packet's: seconds from the session start to the packing of the packet. |
| `held` | The packet's: seconds it waited on the phone before it was sent; `null` for a packet of a client before 0.0.6, which does not send it. |
| `at` | Server time of the record, ms: `receivedAt - round((held ?? 0) * 1000) - round((sentAfter - record.t) * 1000)`; for a late `session.end` whose `ago` is above 0 also `- round(ago * 1000)`. |
| `atExact` | `true` when the packet has `held`; `false`: `at` leaves out the wait on the phone and is approximate. |

`ago` is sent on the late `session.end` the next start writes for a session the system killed: the
seconds from the last write of that session's note to the start. So the row of that end carries the
time the session was last alive, not the time of the next launch, and falls on the same day as its
calendar cell. A row's `day` stays the day the packet was stored, the day a search by range finds
it under.

`records.session` and the packets of `players.export` carry `receivedAt`; a packet's `held` comes
with its stored body. The read adds the `received_at` column of the rows it already reads: no
other row is read.

### A player's calendar

`players.get` and `players.export` carry `calendar` beside `days`. `days` are the days the server
stored a packet of the player on (`player_days`: the index of the player's packets, which export,
delete and history walk). `calendar` are the days the player played on: one cell
`{ day, version, crashed, paid }` a day, by the server time of the records (`at` above), sorted by
day. A packet held on the phone over midnight gives a cell on the day of play; a crash reported by
the next launch marks the day the session was last alive.

- Ingest writes the cells into `player_calendar` in the packet's batch, gated as the player
  statements are, so a repeat writes nothing: at most 2 days a packet (the newest; an older day's
  flags count on the older of the two), never a day more than 7 days before the server's day or
  after it (such a record counts on the server's day). A player's active day costs 2 more written
  rows than before (the row and its delete).
- Rows already stored are not re-dated. Until the first retention run of a server that writes the
  calendar (it writes the `calendar` cursor once), every stored day is a cell too; after it, only
  the stored days up to that day are, so those cells can show the arrival day as well until their
  `player_days` rows leave, at most 32 days.
- The rows are kept 32 days, at most 3 days of them deleted a night; `players.delete` and the
  forget sweep delete an id's rows with its other rows.
- The player numbers (`players.active`, `.new`, `.crashed`, `.payers`, retention, the rolling
  windows, `players.unique`) stay by the day of arrival, from `player_days`.
- The read adds two statements to the batch that reads what is held: no D1 call is added.

### The issue and the index of a record

A `records.search` row and a `players.history` row carry two more keys, always present:

| Key | Meaning |
|---|---|
| `index` | The place of the record in the stored packet's `records`, from 0: the place in the packet, not in the answer (`records.search` filters, `players.history` gives the last record first). `{ packet, index }` is the address `records.get` reads. |
| `issue` | The id of the issue the record was counted in, the `id` of `issues.list` and `issues.get`, as text; `null` otherwise. |

`issue` is `null` for a record whose name is not `error.*` (the id follows the name, not the
severity: a `log.*` record of severity `error` has none), for an error whose fingerprint the hourly
run has not linked to an issue yet (minute 17; after a burst of new errors it can take more than one
run), and for an error entry past the first `limits.errors` (10) of its packet: a real game sends at
most that many distinct errors a session, so only a forged packet is cut. Once shown, an id does not
change. A record is matched to its error entry by the key its packet counted it under (type,
message and the first stack line that is not blank), so a repeat with other deeper frames gets the
id of its entry. No raw fingerprint is returned.

The ids come from the statements that already read the packets: each also returns the packet's
`errors` column and one object of raw fingerprint → issue for its first 10 entries, one primary-key
seek in `issue_raw` each. No D1 call is added to `records.search` or `players.history`; a packet
without errors costs nothing more. A stored `errors` value that is not JSON, an entry without a
`raw` or an element that is not an object costs that packet its ids and the page still answers.
Packets stored before the change get their ids too: nothing is rewritten.

### One record by its address

`records.get` (`GET /v1/read/projects/{project}/packets/{packet}/records/{index}`, admin and dev,
no body): one stored record by the `packet` and the `index` of a row. The answer is the row of the
record, exactly the row `records.search` gives for it (`issue` included), and `trail`, the records
of its packet before it, in stored order. No player id and no `player` block.

- `{index}` is the plain decimal text of a whole number from 0: `2` reads record 2; `02`, `2.0`,
  `1e2`, `2abc`, `-1`, `abc` and a URL with a query string are `400` `bad-input`.
- `404` `not-found` for an unknown project, a packet id no packet has, an emptied packet (also by its
  `gone:<id>` id) and an index past the end of the packet; `403` `forbidden` for the `read` role;
  `503` `stale` for a D1 error.
- The address is not permanent: it answers while the packet is held, at most the project's hot days
  (30 by default), less when the database is cut by size. It stops answering (`404`) once retention,
  `players.delete` or the forget sweep has removed the packet.
- One statement by the packet's own id: the D1 calls of `records.session` (the project lookup, the
  statement, the audit row). The audit row holds `{ packet, index }`, with `error` on a refusal.

### Losses by reason

A game that sends the split of its losses (`droppedBy` beside `dropped`, contract 0.13.0) has it
kept in three places, with no migration and no further D1 call:

- The stored body holds the field as `checkPacket` cleaned it: the ten reasons of contract 01 and
  `other`, never a name from the phone. `records.session` and `players.export` return it inside the
  packet; a packet stored before the server read the split has none.
- The hourly run writes one `metrics` cell a reason, version and platform: the metric
  `dropped.reason`, `k1` the reason, `count` its losses times the sample, `sessions` the packets
  that reported it. `metrics.query` reads it by day, version and platform, with no player value
  and no country or install week (the night writes no detail row for it and reserves none).
- `quality.summary.droppedBy` sums the cells of the range: `{ reason, count, packets }` for each
  reason with a cell, in the order of contract 01, then `other`. Always present; `[]` when no packet
  of the range carried the split.

How to read it beside `dropped`: for a game that keeps the invariant, Σ `droppedBy[].count` equals
its `dropped.records`, and the difference over a range is the losses of games that send no split.
The server does not check the split against `dropped`, so a reader that subtracts clamps the
difference at 0. Σ `droppedBy[].packets` is not a number of packets:
a packet with two reasons is in both. `other` holds the reasons a newer game knows and this server
does not. `records.off` also holds the records the server's own `control` switched off.

The cost against `metricsRows`: at most 11 rows a day for each version and platform pair, and every
hourly run that adds to a cell is charged for it again, so at most 11 × min(24 × pairs, packets)
charged a day. The reason cells are reserved with the other hourly cells and dropped last.

### A player's history

`players.history` (`POST /v1/read/projects/{project}/players/history`, admin only), body
`{ player, cursor?, kinds? }`: the stored `session.*`, `purchase.*`, `economy.*`, `error.*`,
`progress.*` and `game.*` records of one player, reached by the exact id, over the days the server
still holds for that player, whatever their severity (`info` included, which `records.search`
never returns). `game.*` is the schema's free events. `kinds` keeps one to six of `session`,
`purchase`, `economy`, `error`, `progress`, `game`; all six when left out. `offer.*`, `perf.*`,
`log.*` and `support.*` records are not rows. The exact id is named `player` here, as in
`records.search`, while `players.get`, `players.export` and `players.delete` name it `id`; a body
with `id` is refused with `400`. The answer is `{ rows, more, cursor?, range }`:

- A row is one stored record with the columns of its packet: `kind` (the text of `record.name`
  before its first `.`), `day`, `version`, `platform`, `os`, `device`, `ramGb`, `session`,
  `packet`, `build` and `commit` ("The build of a record" above), the time keys of "The time of a
  record" above (`receivedAt`, `sentAfter`, `held`, `at`, `atExact`), `index` and `issue` ("The
  issue and the index of a record" above) and `record` as stored
  (`{ name, t, sev, by, a }`). The server pairs nothing: a session's start and end are two rows. A
  `session.start` row and a `session.end` row carry `record.a.state` when the game sends it: on the
  start where the player was at the start, on an end (the late end of a killed session included)
  where the player was at that session's last background; a text the game builds, stored as sent,
  not read by the server. A `game` row is a free event as stored; in a project whose
  `unknownName` switch is `accept`, an event the schema does not know is a row too, with `record.a`
  `{}`.
- Order: packets by row id descending (the order the server received them), and inside a packet
  the last record first. Rows are not sorted again by `at`.
- `range`: the first and the last day the player has a `player_days` row for, `null` when none; the
  same on every call. Not `days`: that key of `players.get` and `players.export` is a list of days;
  not `held`: that key of a row is the wait of its packet on the phone.
- Bounds of one call: at most 50 000 packet ids walked (`playerCallIds`) and at most 200 packets
  returned (`searchPagePackets`), counted over all the id ranges of the call. The ranges are read
  first without the body; then the bodies of exactly those 200 packets at most are read by id
  (`bodyStatementIds` = 100 ids a statement), so no more than 200 bodies leave D1. Rows are at
  most 200 × 300. D1 calls: at most 5 (the project lookup, the read of what is held, the columns,
  the bodies, the audit row).
- Paging: call again with `cursor` unchanged while `more` is `true`; the last call has no `cursor`
  key. `more: true` means ids of held days are left below, not that a row follows: a call may answer
  `rows: []` and still `more: true`, and it has still read up to 50 000 packet rows. So a console
  pages on demand, one call per "load more", and never loops to the end. `kinds` changes neither
  `more` nor `cursor`. The cursor is a row id of 1 to 16 digits, the first id the next call does not
  read; a cursor of `players.export` means another thing.
- `404` `not-found` for an id with no `players` row and for an id with a `forget` row, also after a
  late packet made its `players` row again, as `players.get`; a `forget` row written while a call
  runs leaves that call with no row. `400` `bad-input` for an id that is
  not 22 characters of `[A-Za-z0-9_-]`, a cursor that is not 1 to 16 digits and a `kinds` list that
  is empty, repeated or unknown, before any read of the game database.
- The answer holds no player id; the audit row holds the hash of the id with the cursor and the
  kinds.

### The under-5 rule

A value built from fewer than 5 sessions, or a player value of fewer than 5 players, is not
returned as a number: `{ value: null, suppressed: true }`, or `players: null` with
`playersWhy: "few"`. Inside a row each value has its own count:

- `metrics.query`: a row that sums cells over a key of the metric it is not grouped by (`k1`,
  `k2`) takes, per day, version, platform (and country and install week on the detail table), the
  largest `sessions` of those cells, then the sum of these: one packet can be in several of them,
  so the returned `sessions` is "at least". `perPlayer` is hidden also when fewer than 5 players
  are active in its group (the plain `sessions` of the `players.active` cell, not its scaled
  `count`).
- `sessions.health`: a mean (`firstScreenMs`, `fps`, `slowShare`, `textureMb`) is left out with
  fewer than 5 values behind it; `firstScreenP50`, `firstScreenP90` and `lengthP50` are `null` with
  fewer than 5 counts in their buckets, each by the plain number (the `sessions` of the cells, not
  their `count`, which the sample multiplies); `crashedPlayers` and `crashFreePlayers` are `null` with
  fewer than 5 active players, in rows by time and by device, memory or screen (for those the
  active players of the range and filters). `firstScreenMs` by time is the mean over the starts that carry
  a load time (`sessions.loadDevice`), not over every start.

**Debug builds.** A row whose every summed cell has a version ending in `-dev` (for
`players.unique`, every `player_days` row counted) is a debug row: every value is a number, also
under 5 and for the counts above, and the row carries `debug: true`. Any other row has no `debug`
key and keeps the rule. `debug` is a reserved row key. It applies to `metrics.query` over cells,
`sessions.health`, the distributions, `players.retention`, `players.unique` and `progress.cohort`
(there a row of one stored step none of whose players is real; a row that folds several steps has no
value and no mark). It never applies where the value spans versions: the "All games" card, the
windows `week` and `month` of `players.active`, and `players.get`, `export`, `delete`.

**A mixed row is judged by its real part.** Since a debug row is shown as numbers, a row that
mixes debug and real cells could give its real part away: a dev row of 3 by version beside a day of
5 tells 2 real sessions. So every under-5 test of a row that is not a debug row reads only the
sessions (or players) of real versions; the values it returns, `sessions` among them, stay the
totals. A row with no debug cell is unchanged.

- Sessions, means, sums, buckets and active players: the `sessions` of the cells whose version is
  not a debug version (over keys, the same largest-per-place sum over those cells).
- A player value of `metric_players`: the `behind` of the row read less the `behind` of the debug
  versions' rows of the same day, keys and platform level, a lower bound (a player seen in two
  versions is taken off twice, which only hides more). When those rows were not stored, a mixed
  row's player value is `null` with `"few"`.
- `players.unique`: the players none of whose counted rows is of a debug version.
- `progress.cohort`: `funnel_steps.real`, the players none of whose packets counted on the step came
  from a debug version. Weeks last counted before `0002_honest_ends.sql` have `real` = `behind`: they
  keep the rule and never carry `debug`.
- `perPlayer` is shown under the debug path only when the row and its `players.active` cells are
  all debug; otherwise the rule above applies to both.
- The windows of `players.active` keep the rule on their total.

In code the debug case is its own path (`shown`, `playersShown`, `isHidden` of `suppress.ts`, each
taking a `RowPart` with `debug` and `real` and no default); `suppress`, `playersOf` and `isSmall`
keep the rule for every caller.

The debug verdict and the real part are aggregates (`MIN(…)`, `SUM(IIF(…))`) over the cells each
query already reads, and the debug versions' player rows come from the statement that already reads
every stored player row of the metric and range; the `sessions` of a row over keys is a nested
`GROUP BY` over the same cells. `sessions.health` by time
reads the `sessions.loadDevice` cells of the range in place of `sessions.count`, and by phone the
`players.active` cells of the range besides its own. No read scans more than the cells of its
metrics and range.

## Events

None. The plugin emits no events.

## Modules

| Folder | Holds | Stage |
|---|---|---|
| `projects/` | the cached project row and each game's database | 2, 6 |
| `ingest/` | `accept` and its steps | 2 |
| `players/` | player rows, unique counts, history, export and delete by id | 2, 4, 5, 6 |
| `time/` | the signed server time | 2 |
| `retention/` | deletion by term and by size | 2, 5 |
| `rollup/` | the hourly and the daily run | 2, 4, 5 |
| `audit/` | the audit log | 4, 6 |
| `read/` | the read API and its role table; `read/run.ts` is `projects.run`, the scheduled kinds run by hand; `read/types.ts` holds the read shapes | 4, 6 |
| `issues/` | grouping errors into issues | 5 |
| `sourcemaps/` | the upload and the frame resolution | 5 |
| `receipts/` | the receipt check, the Apple check, the Google check | 7 |
| `forget/` | a game's request to delete its player's data, and the sweep | 8 |

Module folders never import each other (spec 15 §2.5). What more than one module needs lives in
root files: `types.ts` (the shapes of `Config`, `State`, `Api` and of what the modules give each
other, with the filters, the under-5 shape and its reasons that `sql.ts` and `suppress.ts` use;
the shapes the read API takes and answers are in `read/types.ts`), `http.ts` (answers and refusal layers), `sql.ts`
(D1 helpers and place filters), `bounds.ts` (shared limits and counter names), `budget.ts` (the
budget step and the `control` of an answer), `store.ts` (where packet bodies live, decision D11),
`suppress.ts` (the under-5 rule), `player-facts.ts` and `issue-statements.ts` (the player and
issue statements), `frames.ts` (the frames cache), `hash.ts` (the player hash of an audit row),
`lookup.ts` (the lookup-file format) and `calendar.ts`. `api-root.ts` builds the modules and hands
each the others it uses.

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

A store's answer is compared with the project's `apps` (the app identifiers set when the game is
created, the release id first, at most 4; the game never sends them) and with the product of the
request. A project whose `apps` is empty cannot be checked: every proof is `unverified`, no store
is asked, and `analytics:no-apps` is warned once.

`apple.ts` verifies the signed transaction against the chain it carries, the root pinned to Apple
Root CA - G3, then compares the payload: its `bundleId` must be one of the project's `apps` and its
`productId` the product of the request, else `invalid`. It does not read the certificates' dates.

`google.ts` asks the Play Developer API (`purchases.productsv2.getproductpurchasev2`) with an access
token that `google-token.ts` gets from the service-account secret `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`
(a JWT signed RS256, kept in the isolate until 60 s before it expires). The token does not name its
app, so the project's apps are asked in order until one knows it. `PURCHASED` with a line item of
the product is `valid` (the purchase id is the token, the date `purchaseCompletionTime`);
`PURCHASED` of another product, `CANCELLED`, and a token every app answered with a `4xx` other than
`401`, `403` and `429` are `invalid`; `PENDING`, a `401` (which drops the kept token), `403`, `429`,
`5xx`, a network failure, a body that cannot be read and a secret that is not a service account are
`unverified`. The whole check, the token included, runs inside `limits.requestMs`. The server only
reads: it never acknowledges, consumes or refunds a purchase. Nothing of the secret, the token or
the proof is logged or stored.

## Forget

`POST /v1/forget/{project}?sig=…` with `{ v: 1, player }`. The layers are those of a packet (`413`,
`404`, `401` also for a retired key, `429`, `400`), then the day's request cap (a third of a tenth of
the budget, in `deletes.requests`). An id the server holds (a `players` row, or a `player_days` row
on one of the 33 days) gets a `forget` row and loses its `players` row in one batch, and the answer
is `{ taken: true }`; an unknown id writes nothing and gets the same answer. A game whose `hotDays`
is above 32 takes every id. A packet whose every record was quarantined leaves no `players` row,
so its id is unknown here.

The sweep runs from the request's `waitUntil` and from the 5-minute cron: a cursor row
(`cursors.name = 'forget'`) moves idle, listing, walking (50 000 packet ids a step), ending (50 ids
a slice), and every step changes the cursor by compare-and-set, so two invocations never repeat a
deletion. An invocation stops at 20 s, at 50 D1 calls, at `limits.forgetRead` rows read in
`deletes.read`, or at a tenth of the budget in `deletes.rows` while no request is 7 days old. An id
whose packet landed on a day the pass did not walk is put back for the next pass, one hour later.
An ending slice also deletes the `player_calendar` rows of its ids: the 33 days by the key, then
every older day, so a cell of a packet that landed during the pass goes too. `players.get`,
`players.export` and `players.history` of an id with a `forget` row answer `404`;
`quality.summary` carries `deletes`.

Ingest stores a packet on the newest stored day when the clock is behind it, so the days of
`packets` never go back (the sweep walks them in order).

The specification is `.planning/specs/02-server.md` as changed by `.planning/specs/04-players.md`
and the change's `delta-spec-forget.md`.

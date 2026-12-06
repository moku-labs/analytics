# game plugin (`@moku-labs/analytics/game`, plugin name `analytics`)

The collector half of Moku Analytics for a game on `@moku-labs/game`: anonymous telemetry, errors,
sessions, performance, logs and a support link. Specification: `.planning/specs/03-game.md`, as
changed by `.planning/specs/04-players.md`.

Two rules hold everywhere. No method throws (every call runs inside `guard`; the third caught failure
blows the fuse and the collector goes quiet for the session). Nothing waits on the network: a request
is sent only after the first `flow:rest`, and a failure loses data and never hurts the game.

The verified server time (`clock`) and purchase receipts (`receipts`) are described below. Neither
reads the player's analytics switch: they are not statistics.

## Config

Set it through `pluginConfigs: { analytics: { ... } }`. `project: ""` switches the plugin off.

| Key | Meaning |
|---|---|
| `project`, `endpoint`, `key` | The project id, the analytics server and the signing key (not a secret). |
| `timeKey` | Public key that checks the server time. |
| `version`, `build` | The game version and build number, by hand. |
| `schema` | The game's schema from `defineSchema`. |
| `transport` | Limits, each only lowered: `records`, `packetBytes`, `queuePackets`, `queueDays`, `storageBytes`, `packetsPerDay`, `requestMs`, `dev` (`"auto"`, `"log"`, `"send"`). |
| `sessions` | `backgroundSeconds`: a longer background ends the session. |
| `seams` | The outside world (`fetch`, `storage`, `now`, `ticks`, `random`, `verify`, `device`); `chaos(kind)` gives seams that all fail. |

## API

`app.analytics`: `track(input)`, `flush()`, `status()`, `receipts.check(input)`, `support.mailto()`.

`track` records one game event and returns at once. Build the input with `trackOf(schema)`, which
types every name, field, track, step, offer and place from the schema:

```ts
const track = trackOf(schema);
fx.start(track("album.packOpened", { rarity: "rare", fresh: true })); // a node effect
ctx.require(analyticsPlugin).track(track.record("album.packOpened", { rarity: "rare", fresh: true }));
```

A name or field the schema does not know is dropped and counted in `status().dropped`.

## Consent

The player's switch lives in the game's save, at the path `schema.consent`. Off means nothing is
sent, the buffer, the queue and the trail are emptied, the session ends without a record, and
`status().player` is `null`. On again starts a new session with the stored player id. A schema
without `consent` counts as on.

## Server time

Every ingest answer carries a signed time. The plugin checks that its nonce is the id of the packet it
sent and that `seams.verify` accepts the signature over `{project}.{nonce}.{now}` with `timeKey`
(ECDSA P-256; the raw key in base64url, or the SPKI key in base64 that `project:create` prints). A
time that fails the check, stalls past `transport.requestMs` or cannot be checked (no `timeKey`, no
`crypto.subtle`) is no sample. At the first `flow:rest` of a start, when no packet is on its way and
no sample came, the plugin asks `GET {endpoint}/v1/time/{project}?nonce=…` once.

The game time is `serverNow + (ticks - atTicks)`. The source is `"server"` after a sample, `"counter"`
after the next background (the tick counter kept running), and `"device"` when there is no sample or
the tick counter went back. `status().clock` and the `clock` field of `session.start` report it. The
plugin only reports the source: the 48 h cap of the soft case belongs to the game.

## Receipts

`receipts.check(input)` sends `POST {endpoint}/v1/receipt/{project}?sig=…` with
`{ store, product, proof }` and answers by one `analytics:receipt` event per call. The verdict is the
server's on a `200`; anything else is `"unverified"`: another status, a timeout, a network error, a
quiet period of the server, no first `flow:rest` yet, a blown fuse, no project, a malformed input. It
never touches the purchase. The proof is sent and then forgotten: it is not stored and not logged.

## Events

- `analytics:time`: a verified time sample or a change of the time source.
- `analytics:receipt`: the server's verdict on one `receipts.check`.

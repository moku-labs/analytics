# game plugin (`@moku-labs/analytics/game`, plugin name `analytics`)

Very Complex tier: one plugin made of module folders (`sessions`, `records`, `transport`, `clock`,
`receipts`, `forget` and others) over one shared state.

The collector half of Moku Analytics for a game on `@moku-labs/game`: anonymous telemetry, errors,
sessions, performance, logs and a support link. Specification: `.planning/specs/03-game.md`, as
changed by `.planning/specs/04-players.md`.

Two rules hold everywhere. No method throws (every call runs inside `guard`; the third caught failure
blows the fuse and the collector goes quiet for the session). Nothing waits on the network: a request
is sent only after the first `flow:rest`, and a failure loses data and never hurts the game.

The verified server time (`clock`), purchase receipts (`receipts`) and the deletion of a player's data
(`forget`) are described below. None of them reads the player's analytics switch: they are not
statistics.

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

`app.analytics`: `track(input)`, `flush()`, `status()`, `receipts.check(input)`, `support.mailto()`,
`forget()`.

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
without `consent` counts as on. `forget()` does not write this value: see "Forgetting a player".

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

## Forgetting a player

`forget()` is the game's "Delete my data" button. It never throws, returns at once and waits for
nothing. It deletes the history of the **current player id**, on the phone at once and on the server as
soon as the server can be asked:

- On the phone, in the call: the request is stored (key `forget`: the id, the day of the call, its own
  pause and quiet time), the buffer, the queue and the trail are emptied, the session ends without a
  record, and the stored player id is removed. If the request cannot be stored (storage full or
  failing) nothing else is done and `analytics:forgotten { taken: false, reason: "storage" }` comes. A
  blown fuse does not stop this local part; it only stops sending.
- On the server: the request is sent after the first `flow:rest`, whatever the player's analytics
  switch and `control.collect` say, one request at a time with packets, through
  `POST {endpoint}/v1/forget/{project}?sig=…`. It has its own growing pause (in starts) and quiet time,
  is not held by the packets' pause or quiet time, does not count against `packetsPerDay`, and survives
  a restart. A packet in flight is answered first.

**Consent is not written by `forget()`.** The switch is a value of the game's save, read on every
load and every `flow:edge`. A game that wants "delete and stop" sets its consent value to off and calls
`forget()`, in either order. With consent left on, `forget()` itself begins a new session under a new
id (once the plugin has started; before the start, the start does) and collection goes on under it; a
schema without `consent` always behaves so. Each session after the call runs under a new id: a stored
`player` key equal to the id of the pending request counts as absent, so an id that was asked to be
forgotten never runs a session, even when the storage could not remove its key.

**One request at a time.** A call while a request is pending changes nothing and emits
`analytics:forgotten { taken: false, reason: "pending" }`. With consent left on, a new id exists by
then and its own history is deleted by a call made after the first request is answered.
`status().forget` is `"pending"` until the request ends.

How a request ends (every ending is one `analytics:forgotten` event):

| Answer | What happens |
|---|---|
| `200` `{ taken: true }` | the request is removed; `{ taken: true }` |
| `200` `{ taken: false, quietHours }` | kept; no send for `quietHours` |
| `429` | kept; quiet for 1 hour |
| `404` | kept; quiet for 1 day |
| `400`, `401`, `413` | removed; `{ taken: false, reason: "refused", id }` |
| anything else, a timeout, a stall | kept; the growing pause |
| the month of the call is 14 or more months back | removed; `{ taken: false, reason: "expired" }`: the server's own term has deleted the rows by then |

A build whose project key was retired gets `401`, so its request ends as `refused`. The `id` of that
event is the only place the plugin shows an id of a forget request (no log line, no other event does):
show it to the player for a letter to support. The other reasons without a request are `"no-id"` (no
player id exists), `"no-project"` (`project: ""`; the local part still runs), `"dev"` (a dev build logs
one line without the id and sends nothing) and `"pending"`. If removing the stored request fails after
a `200`, it is sent again at a later start (the server answers `taken: true` and writes nothing) and
the event is emitted again. An app that died inside the local part finishes it at the next start,
before anything is collected.

## Events

- `analytics:time`: a verified time sample or a change of the time source.
- `analytics:receipt`: the server's verdict on one `receipts.check`.
- `analytics:forgotten`: how one `forget()` request ended: `{ taken, reason?, id? }`; `id` only with
  `"refused"`.

## Dependencies

The plugin `depends` on four plugins of `@moku-labs/game`:

- `flowPlugin`: the track effect is registered on its `fx`, and its events `flow:edge`, `flow:rest`
  and `flow:error` drive the screens, the economy and progress records, the first request and the errors.
- `lifecyclePlugin`: its event `lifecycle:changed` ends and starts sessions, switches the time source
  and reports a lost GPU. It is a dependency to type that hook; the plugin calls no method of it.
- `modelPlugin`: the committed save is read through its store, for the consent switch and for the values
  at the currency and progress paths of the schema. It is resolved once, on the first event that needs it.
- `timePlugin`: the frame callback `onFrame("render")` counts frames for the performance summary.

`rendererPlugin` is optional: when the app has it, the performance summary adds the texture memory.

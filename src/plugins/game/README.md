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
| `version`, `build`, `commit` | The game version and build number, by hand, and the short hash of the commit the build was made from, 7 lowercase hex characters, `-dirty` after them for a changed tree; `""` on a dev page: nothing is sent. |
| `state` | A function `(player, session, now) => string` that says where the player is; see Sessions. Optional. |
| `schema` | The game's schema from `defineSchema`. |
| `transport` | Limits, each only lowered: `records`, `packetBytes`, `queuePackets`, `queueDays`, `storageBytes`, `packetsPerDay`, `requestMs`, `dev` (`"auto"`, `"log"`, `"send"`). |
| `sessions` | `backgroundSeconds`: a longer background ends the session. |
| `seams` | The outside world (`fetch`, `storage`, `now`, `ticks`, `random`, `verify`, `device`); `chaos(kind)` gives seams that all fail. |
| `context` | The error context (below): `enabled`, `bytes`, `nodes`, `text`, `depth`, `inputs`, `logs`, `uiDepth`. Optional. |

The `context` member with its defaults:

```ts
context: {
  enabled: true, // false: an error is sent with no context and nothing is read from the engine
  bytes: 24_000, // the whole context; at most 40 000
  nodes: 4000, // values the walk visits; at most 10 000
  text: 200, // characters of a string or a key: a longer one is cut to 199 and "…"
  depth: 10, // levels of nesting
  inputs: 10, // the last answers of the flow journal; 0 leaves the part out
  logs: 30, // the last log lines; 0 leaves the part out
  uiDepth: 4 // levels of the ui tree; 0 leaves the tree out and does not call ui.tree()
}
```

A value that is not a finite number of 0 or more keeps its default. `bytes` and `nodes` above the
ceilings are clamped to them: the server drops a context over 40 000 bytes or 10 000 values.

## Device

Every packet says the phone's model (`from.device`) and memory (`from.ramGb`). Each comes from the
first source that names it:

1. The native shell: `__MOKU_NATIVE__.device.model` and `.device.ramGb` (`@moku-labs/native` 0.3.29
   and later, iOS and Android). The memory is the installed size rounded up to a whole GB. An iPhone
   is named by its hardware identifier with a dot for the comma: `"iPhone15.2"`.
2. The page: the model of an Android user agent (`"K"` in Chrome) and `navigator.deviceMemory`
   (Chrome only, coarse: `4` on a 6 GB phone).

Without either the value is `null`: the web outside Chrome on Android, and an iPhone whose build has
an older shell. An iOS game needs a phone build made with native 0.3.29 or later to send them. The
plugin reads the shell's global itself, so any engine version works. Only the model name and the
memory size are read, never an identifier of a phone.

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

A name or field the schema does not know is dropped and counted in `status().dropped`. That number
is every loss of this start, all reasons together; the packet carries the split by reason (see
"Losses by reason").

## Sessions

A session begins when the save is loaded with the player's switch on. Its length is its time in the
foreground: `session.end` carries `seconds`, the tick time since the start less the time spent in the
background, rounded to milliseconds. A background of at most `sessions.backgroundSeconds` is followed
by `session.resume` and leaves the length; a longer one ends the session `exited` with `seconds` taken
at the moment of the background, and a new session begins. The time away is the larger of the tick
difference and the device-clock difference (a clock that went back counts as 0), so a tick counter
that stands still while the phone sleeps cannot keep a session going for hours. `end` called while the
app is in the background also stops the length at the background.

A session may begin while the app is in the background (the system started the app, or the player left
before the save was loaded): the engine's pause reasons hold `"background"`. Such a session begins in
the background, and only its note says so: no `session.background` and no packet is added. Killed
there it is closed `exited`, with `seconds: 0` and no `state`. A resume works as after any background,
and `session.start` is written at the first screen. It has no `firstScreenMs`, as no later start of
that run has: the number counts from the launch and would hold the wait.

The session note (key `trail`) is written at the start, at every background and resume, and at an
error nobody caught. It carries the current screen and the time of its write (`at`, the device clock in
milliseconds) at every write, and `seconds` and `state` (below) only when written in the background.
A session the system killed is closed by the next start with a late `session.end`: `status`, its
`session` id, `screen` when the note has it, `seconds` and `state` when it was killed in the
background, and `ago`, the seconds from the last write of the note to that start. `ago` is left out
when the note has no time (an older install) and when the device clock went back since; the own end
of a session never has it. A session killed in the foreground has no length. The late end takes the
version of the next start's packet, and its day is the day of the note's last write when the server
knows `ago`.

`state` is a short text that says where the player is (level, step, live events), built by the
game's own function `config.state` (type `StateReader`, exported from `@moku-labs/analytics/game`).
The function gets the two committed documents of the save, `player` and `session`, and the game time
in milliseconds (the server time while a signed sample holds). `session.start` carries where the
player is at the start; a `session.end` carries where the player was at the session's last
background: the own end of a session that ended in the background, and the late end of a session
the system killed there (the text is kept in the note). A start written late (before the first
screen, with the network closed) and an end in the foreground carry none. The function is called
once at a start and once at every background, never at an end, and only when the record would be
taken. It must be synchronous and cheap: it reads the two documents and joins a text, with no I/O,
no walk of a large list and no JSON, as it runs on the game's thread and cannot be stopped. The text
is at most 160 characters of letters `A-Z a-z`, digits, space and `: . , / -`, and never holds the
player id. Nothing a person typed (a name, a chat line) may go into it: the package cannot check
that, it is the game's obligation. A text that breaks a rule, a promise (an `async` function) and a
throw send no `state` and change nothing else: the record is written, nothing is logged or counted,
the fuse is not touched. The package does not read the text.

```ts
pluginConfigs: {
  analytics: {
    // "L12 X15 E05:4/tea": level, step, and the live event with its day and its name.
    state: (player, session) => {
      const { level, step } = session as { level: number; step: number };
      const { event } = player as { event: { id: string; day: number; name: string } };
      return `L${level} X${step} E${event.id}:${event.day}/${event.name}`;
    }
  }
}
```

## Sending

A packet is packed with `sentAfter`, the seconds from the session start to the packing, and waits in
the queue with the device time of its packing. Every send adds `held`, the seconds it waited, with
millisecond precision, to the text that is signed and posted; the queued entry never changes, so a
retry works `held` out again. A packet is fitted to `packetBytes` less 24 bytes, the room `held` needs.
The body goes as it was queued (no `held`) when the entry comes from an older install, the device
clock went back, the body is no packet, or `held` would push it over `packetBytes`. The server works
out the time of a record as `received - held - (sentAfter - t)`.

### Losses by reason

Every packet carries `dropped`, what was lost on the phone since the packet before, and next to it
`droppedBy`, the same losses split by reason. Only the reasons with a count are in it, its values add
up to `dropped`, and the key is absent when nothing was lost (such a body is byte for byte what it was
before the split). The field is measured with the body, so it stays inside the byte cap.

| Reason | Unit | Counted when |
|---|---|---|
| `records.buffer` | records | the buffer is full (`transport.records`, 300) |
| `records.off` | records | the collector is off, no session is open, or `control` blocks the name (this includes what the server itself switched off) |
| `records.unknown` | records | the name is not in the schema; a `track()` with a name it cannot resolve, in any state of the collector |
| `fields.removed` | fields | a field the schema does not list or of the wrong type; an error stack shortened to 500 characters to fit a packet (the record is kept) |
| `errors.limit` | records | a new distinct error past 10 a session |
| `records.fit` | records | records cut so a packet fits its byte cap; every record of a packet that fits after no cut |
| `packets.queue` | packets | the queue is trimmed: 7 days, 20 packets, 200 000 bytes |
| `packets.refused` | packets | the server answered 400, 401, 413 or 404 |
| `failures.storage` | failures | a write to phone storage threw |
| `failures.guard` | failures | a guarded function threw |

The counts are of different things, so a sum over reasons is `dropped` and nothing more. Sampling,
the daily send allowance and the clears of consent-off and forget are not losses and are not counted.

The counts no packet has reported yet are kept under the key `moku.analytics.losses` (counts under
the ten names, nothing else: no player id, no session, no time). They are written at every pack and
after a refused packet, only when they changed, never per loss; a phone that loses nothing writes
nothing. The reported counts leave the key before their packet reaches the queue. The next start
takes the key out of storage as it reads it and reports what it held in its first packet: that
packet's `dropped` holds them while `status().dropped` of that start does not. A storage that will not
let the key go gives its counts to nobody. What a kill still loses: the counts made since the last
pack when the system kills the app with no background event, and counts carried from an earlier start
when this start is killed too before its first pack.

## Logs

Warnings and errors of `ctx.log` become records. An event the schema lists under `log` is
`log.<event>` with the fields the schema allows. Any other event is `log.unknown` with its level and
`event`, the entry's event, when it is 1 to 64 characters of `[A-Za-z0-9_ :.,-]` (the engine writes
`assets: texture is not loaded yet`); otherwise without `event`. The entry's data is never sent. At
most 5 `log.unknown` records of one event a session; entries with no usable event share one count,
and so does every event past the 32nd distinct one. The entries past the cap are not recorded and not
counted in `dropped`. The plugin's own entries (`analytics:*`) are never taken.

Two kinds of entries the schema does not list are no log record. An entry of level `error` that
carries an exception is an error record (next section). `flow:error` is left to its hook, which
records `error.flow`: one fact gives one record.

## Errors and their context

The page's `error` and `unhandledrejection`, `flow:error`, a lost GPU and an exception that was
caught and logged become `error.*` records with the type, the message and the stack. At most 10
distinct errors a session, all sources together; a repeat only counts. A new session starts the
count again.

Only an error with `handled: false` marks the session, for the rest of its life: killed on screen
after it, the session is closed `unhandled`. After a handled one (caught and logged, rolled back by
the flow, a GPU that was restored) the same kill is closed `abnormal`.

### An exception that was caught and logged

The engine catches most failures itself so that the game keeps running (a ui root that fails to
render, a system, a listener, the stop of the game graph, a failed hook) and reports them only
through `ctx.log.error`. Such an entry, from the engine or from the game's own code, is recorded
as an error and not as a log line, when the schema does not list its event under `log`:

| Field | Value |
|---|---|
| `name` | `error.exception` |
| `by` | `"log"` (an uncaught exception has `"window"`) |
| `handled` | `true`: the code that caught it went on |
| `type` | the log event, such as `ui:root-failed` or `[game] The graph stopped.` |
| `message` | the exception's message; `<name>: <message>` when the exception's own name arrived and is not `Error` |
| `stack` | the exception's stack, `""` when the entry holds only its text |
| `screen`, `context` | as for every error |

What counts as an exception is the entry's `data.error`: an `Error`; an object with a `message` or
a `stack` key, which is what the logger writes for `log.error(event, data, error)`; or a text that
is not empty (`String(error)`). No other field of the entry's data leaves the phone. An entry with
no exception, a warning, and an entry of an event the schema lists stay log records.

The logger of `@moku-labs/common` keeps the message and the stack of a third-argument error and
drops its name, so the event name is the type: it says where the exception was caught, and the
server groups the issues by it.

To pass an exception from game code:

```ts
try {
  openAlbum();
} catch (error) {
  ctx.log.error("album:open-failed", { page }, error instanceof Error ? error : new Error(String(error)));
}
```

A lost GPU is one `error.gpu-lost` a loss, and its `handled` says how the loss ended, never at the
loss itself. The engine pauses the game with the lifecycle reason `device-lost` and then restores in
place, reloads the page, or stays paused when every restore fails:

| The loss ends | The record |
|---|---|
| Restored in place: the reason is popped | at the pop, `handled: true` |
| The page reloaded: the next start logs `renderer:gpu-lost-before` with `reloaded: true` | late, when a later start opens a session, `handled: true` |
| Every restore failed: that entry has `restoreFailed: true`, also next to `reloaded: true` | late, when a later start opens a session, `handled: false` |
| Neither: the game stayed paused and was closed | late, when a later start opens a session, `handled: false` |

A loss while collection is off (consent off, `control.collect: false`, the fuse) leaves nothing: no
note, no record at the pop, none later. With collection on, the push stores a note (key `gpu`:
`{ "reloaded": false }`); a second push before the pop writes the same one note again. The pop
removes it.

Since `@moku-labs/game` 0.15.259 the engine gives every loss a key, `lossId`. The plugin reads it
from the engine's log line `renderer:gpu-lost`, which the engine writes in the same synchronous
call as the push, and adds it to the note: `{ "reloaded": false, "lossId": "1796884910031-1" }`.
The line reaches the plugin before its `lifecycle:changed` hook or after it (the kernel runs only
an event's first hook inside `emit`); both orders give the same note. Only a string
of 1 to 64 characters is kept, and nothing else of the line. A note with a key takes only the
`renderer:gpu-lost-before` entry with the same `lossId` as the outcome of its loss: the reload of
another loss does not mark it, and `restoreFailed: true` in its own entry means the page never
left, so the record says `handled: false`. A note without a key (an older engine, or a note
0.0.7 wrote) takes any entry with `reloaded: true`, as before. A stored note whose `lossId` is
anything but such a string is damaged.

The note stays until its record is written. A start reads it and keeps it; a damaged one is removed
and records nothing. The engine logs its entry once, when the renderer starts, which in a game is
before this plugin, so the start reads the lines the log already holds (`ctx.log.trace()`) and the
log sink takes one logged later; seen while the note waits, the entry is written into the note as
`reloaded: true`. The late record is written when a session opens with collection on, which is
after every plugin started (the save loads in `flow.run()`), so the entry was seen by then: with
`handled: true` when the entry was seen, at this start or kept in the note by an earlier one, else
`handled: false`; then the note is removed. A start that opens no session for another reason
(`control.collect: false`, the fuse, or closed before the save loaded) records nothing and keeps the
note for the next one. The record carries the
type, the message, the stack and `handled` only: no context and no screen, which would be this
run's, and nothing of the engine's entry. Being written at the open, it takes the error's key before
a loss of the new run, which then only counts. Consent switched off, a start whose save has consent
already off, and `forget()` remove the note and forget the loss, of this run or the last.

The first occurrence of each error carries `context`: the game state at that moment, read from what
the engine already keeps, so nothing is added per frame, per edge or per log line.

| Part | Read from | Holds |
|---|---|---|
| `flow` | `flow.state()`, and the `flow:error` event | `path`, `mode`, `stack` (the top frame with its `input`), `waiting`; for `error.flow` also `failed`, `rolledBackTo`, `retry` |
| `inputs` | `flow.history()` | the last `inputs` answers, oldest first: `{ path, outcome, payload, next }` |
| `perf` | `renderer.stats()`, `time.rate()`, the frame counts | `fps`, `frameMs`, `drawn`, `textureMb`, `views`, `slowShare`, `rate`, `ramGb` |
| `screen` | `scenes.current()`, `ui.tree()` | `scene` and the tree to `uiDepth` levels: `{ key, type, state?, children? }`, no text, no values, no rects |
| `logs` | `ctx.log.trace()` | the last `logs` lines but the plugin's own, oldest first: `{ level, event, t, data? }`; `data` only with the fields `schema.log` allows for the event |
| `player`, `session` | `model.store.snapshot()` | the two save documents, trimmed |

A part whose plugin is not in the app, or whose read throws, is left out and named in
`context.missing`. The parts are trimmed by one bounded walk with the `context` bounds of the config;
every cut leaves a marker `{ "…": n }`, and `context.cut` names the branches cut to fit the bytes.
A packet over its bytes first reduces the contexts to `flow` and `perf`, oldest first, and removes
them only after the ordinary records: an error is never lost for its context. A build that throws
counts as one caught failure and switches the context off for the session; the error is still sent.

Never sent, in any part:

- a key containing `playerId`, `transactionId`, `token`, `proof`, `receipt`, `email`, `password` or
  `purchase`, in any case. A key that only contains one goes too: a currency named `tokens` or a list
  named `purchases` is not in the context. Rename such a field if the context should show it;
- any string containing the player's analytics id;
- the paths the game lists in `schema.context.exclude`, each a list of keys whose first is `player`,
  `session`, `flow`, `inputs` or `logs` (at most 50). An array met on the way applies the rest of
  the path to each element:

```ts
const schema = defineSchema({
  version: "1-0-0",
  context: { exclude: [["session", "sheet"], ["inputs", "payload", "code"]] }
});
```

## Consent

The player's switch lives in the game's save, at the path `schema.consent`. Off means nothing is
sent, the buffer, the queue and the session note are emptied, the session ends without a record, and
`status().player` is `null`. The loss counts not reported yet go with the queue, in memory and under
`losses`; losses counted while the switch is off are reported after it is on again, and nothing is
written under `losses` while it is off. On again starts a new session with the stored player id. A
schema without `consent` counts as on. `forget()` does not write this value: see "Forgetting a player".

## Server time

Every ingest answer carries a signed time. The plugin checks that its nonce is the id of the packet it
sent and that `seams.verify` accepts the signature over `{project}.{nonce}.{now}` with `timeKey`
(ECDSA P-256; the raw key in base64url, or the SPKI key in base64 that `project:create` prints). A
time that fails the check, stalls past `transport.requestMs` or cannot be checked (no `timeKey`, no
`crypto.subtle`) is no sample. At the first `flow:rest` of a start, when no packet is on its way and
no sample came, the plugin asks `GET {endpoint}/v1/time/{project}?nonce=…` once. Without a `timeKey`
it never asks: no answer could be checked.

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
  pause and quiet time), the buffer, the queue and the session note are emptied, a lost GPU of this
  run or the last is forgotten with its note (it is never recorded under the new id), the session
  ends without a record, the loss counts not reported yet are forgotten with the key `losses` (the
  first packet under the new id carries none of the old one's), and the stored player id is removed.
  If the request cannot be stored (storage full or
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
  and reports a lost GPU. Its `reasons()` is read when a session begins, to know whether the app is in
  the background.
- `modelPlugin`: the committed save is read through its store, for the consent switch and for the values
  at the currency and progress paths of the schema. It is resolved once, on the first event that needs it.
- `timePlugin`: the frame callback `onFrame("render")` counts frames for the performance summary.

`rendererPlugin` is optional: when the app has it, the performance summary adds the texture memory.

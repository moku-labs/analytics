# game plugin (`@moku-labs/analytics/game`, plugin name `analytics`)

Placeholder of skeleton wave 1. The collector half of Moku Analytics for a game on
`@moku-labs/game`: telemetry, errors, sessions, logs, the verified server time and
purchase-receipt checks. Specification: `.planning/specs/03-game.md`, as changed by
`.planning/specs/04-players.md`.

In the skeleton every method of `app.analytics` is a no-op that returns its neutral value
(`status()` reports `collecting: false` and `player: null`, `support.mailto()` returns `""`), and the
lifecycle does nothing: no call of the plugin throws in any build state. Build stage 3 switches on
`guard`, `identity`, `records`, `sessions`, `errors`, `perf`, `transport` and `support`; stage 7
switches on `clock` and `receipts`.

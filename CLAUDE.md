# Moku Analytics

`@moku-labs/analytics`: anonymous telemetry, errors, sessions, logs, a server clock and
purchase-receipt checks for games on `@moku-labs/game`, with a Cloudflare server plugin for
`@moku-labs/worker`.

## Package Manager

Use `bun` exclusively — never npm, yarn, or pnpm.

## Scripts

- `bun run build` — Build with tsdown
- `bun run lint` — Biome check + oxlint
- `bun run lint:fix` — Auto-fix lint issues
- `bun run format` — Format with Biome
- `bun run test` — Run all tests (vitest)
- `bun run test:unit` — Unit tests only
- `bun run test:integration` — Integration tests only
- `bun run test:coverage` — Tests with coverage

## Code Style

- **Formatter:** Biome (2-space indent, double quotes, semicolons, no trailing commas)
- **Linter:** Biome + oxlint (`.oxlintrc.json`: unicorn, jsdoc and abbreviation rules)
- **TypeScript:** 7, strict mode with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`
- **Imports:** Use `import type`, enforced by Biome `useImportType`
- **JSDoc:** Required on all source exports with descriptions, params, returns, and examples

## Architecture

A plugin package, not a framework with its own app. It has no `createCoreConfig` and no
`createApp`: each plugin is made with the `createPlugin` of the framework that hosts it.

| Entry | Holds | Made with | Host app |
|---|---|---|---|
| `@moku-labs/analytics` | `defineSchema`, record and packet types. Runtime-free | plain TypeScript | game and server |
| `@moku-labs/analytics/game` | `analyticsPlugin` | `createPlugin` of `@moku-labs/game` | the game |
| `@moku-labs/analytics/server` | `analyticsPlugin` | `createPlugin` of `@moku-labs/worker` | the console worker |

`@moku-labs/game` and `@moku-labs/worker` are optional peer dependencies: a game pulls no server
code, a server pulls no engine. The engine knows nothing about analytics.

Three hard rules for every design choice:

1. The game matters more than analytics: no call throws, nothing waits on the network, a failure
   loses data and never hurts the game.
2. Protection from spam and replays, with rate limits at every layer.
3. Costs stay capped: when a limit is hit analytics stops and the game keeps working.

The word is "schema", never "catalog". All repository text is English.

## Testing

- Vitest with unit + integration projects
- Package-level tests: `tests/unit/` and `tests/integration/` (cross-plugin scenarios)
- Plugin-specific tests: `src/plugins/[name]/__tests__/unit/` and `__tests__/integration/` (colocated inside each plugin)
- 90% coverage threshold
- Never put plugin-specific tests in root `tests/`

## Moku Development Toolkit

This project uses the **moku** Claude Code plugin. Talk to it in plain words — the `moku` conductor
skill works out where the project stands and drives the lifecycle (intake, brainstorm, design, plan,
build, verify, e2e, release, close).

Underneath the conversation, `moku-rails` enforces the order: a source file cannot be written before
the station that is allowed to write it. When a write is refused, the reason names the missing step.

Useful directly:

- `/moku:status` — where the project stands.
- `/moku:check` — diagnostics on the installation and the project.
- `/moku:verify` — the validator fan-out with the auto-fix loop.
- `/moku:upgrade` — move the toolchain to the current target stack.

## Specification

For questions about how things should be implemented, refer to the [Moku Core specification](https://github.com/moku-labs/core/tree/main/specification).

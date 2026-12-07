/**
 * @file game plugin — the hooks and the lifecycle. `start` registers the effect handler, the log
 * sink, the window listeners and the frame callback, and reads the stored `control`, the pause and
 * the queue and the request to forget the player (finishing its local part when the app died inside
 * it): all synchronous, no network call, nothing with `project: ""`. The session starts when
 * the save is loaded (`model:committed` `load`), so consent is read from the save. `stop` writes the
 * end of the session, packs, clears the session note, makes one last send nobody waits for and runs every
 * disposer. Every hook body runs through `guard`.
 */
import { registerTrack } from "./effect";
import { createDeviceLostHandler, createFlowErrorHandler } from "./errors/handlers";
import { dispose } from "./fuse";
import { createKit, createScope } from "./kit";
import { applyConsent, consentOf, createPlayerReader, readConsent } from "./records/consent";
import { createWatcher, isSaveUnchanged } from "./records/handlers";
import { createLogSink } from "./records/sink";
import type { GameContext, GameHooks, GameTeardownContext } from "./types";

/**
 * Builds the hooks on the host's events: `model:committed` (the session, the baselines, consent),
 * `flow:edge` (economy, progress, consent, the screen), `flow:rest` (the first screen, the network),
 * `flow:error` (errors) and `lifecycle:changed` (sessions, a lost GPU). Each handler is guarded and
 * does nothing before `start` ran with a project.
 *
 * @param ctx - The plugin context.
 * @returns The hook handlers.
 */
export function createHooks(ctx: GameContext): GameHooks {
  const scope = createScope(ctx);
  const kit = createKit(scope);
  const { state } = scope;
  const readPlayer = createPlayerReader(scope);
  const watcher = createWatcher(scope, kit, readPlayer);
  const lost = createDeviceLostHandler(scope, kit);
  const wrap = kit.guard.wrap;
  const clockChanged = wrap("clock", kit.clock.changed);

  return {
    "model:committed": wrap("committed", event => {
      if (!state.core.started || event.cause === "edge") return;
      watcher.sync();
      if (event.cause === "load" && state.sessions.session === undefined) {
        state.core.consent = readConsent(scope, readPlayer);
        kit.sessions.begin();
      } else {
        applyConsent(scope, kit, readConsent(scope, readPlayer));
      }
    }),
    "flow:edge": wrap("edge", event => {
      if (!state.core.started) return;

      // One read of the save serves the consent switch and the watcher: nothing between them
      // commits to the model. An edge that changed nothing in the save reads nothing.
      if (!isSaveUnchanged(event)) {
        const player = readPlayer();
        applyConsent(scope, kit, consentOf(scope, player));
        watcher.edge(event, player);
      }

      // The screen the player is on, for the records and the errors.
      state.core.screen = event.next;
      kit.perf.screen(event.next);
    }),
    "flow:rest": wrap("rest", event => {
      if (!state.core.started) return;
      state.core.screen = event.path;
      kit.perf.screen(event.path);
      kit.sessions.rest();
      kit.transport.rest();
      kit.clock.ask();
    }),
    "flow:error": createFlowErrorHandler(scope, kit),
    "lifecycle:changed": wrap("lifecycle", event => {
      if (!state.core.started) return;
      // The clock first, so a session that starts on resume reads the right source; on its own
      // guard, so a failure there leaves the session untouched.
      clockChanged(event);
      kit.sessions.changed(event);
      lost(event);
    })
  };
}

/**
 * Starts the collector; see the file comment. Each step runs on its own through `guard`, so one
 * that fails leaves the others. Never throws.
 *
 * @param ctx - The plugin context.
 */
export function start(ctx: GameContext): void {
  if (ctx.config.project === "") return;
  const scope = createScope(ctx);
  const kit = createKit(scope);
  const { state } = scope;
  state.core.started = true;
  const steps: [string, () => unknown][] = [
    ["load", kit.transport.load],
    ["forget", kit.forget.load],
    ["effect", () => registerTrack(scope, kit)],
    ["sink", () => ctx.log.addSink(createLogSink(scope, kit))],
    ["errors", kit.errors.listen],
    ["perf", kit.perf.listen]
  ];
  for (const [name, step] of steps) {
    kit.guard.wrap(name, () => {
      const remover = step();
      if (typeof remover === "function") state.core.disposers.push(remover as () => void);
    })();
  }
}

/**
 * Stops the collector with the teardown context; see the file comment. Never throws; silent, as the
 * teardown context has no log.
 *
 * @param ctx - The teardown context.
 */
export function stop(ctx: GameTeardownContext): void {
  const { state } = ctx;
  if (!state.core.started) return;
  const kit = createKit(createScope(ctx));
  kit.guard.wrap("stop", () => {
    kit.sessions.end("ok");
    kit.transport.send();
  })();
  dispose(state);
  state.core.started = false;
}

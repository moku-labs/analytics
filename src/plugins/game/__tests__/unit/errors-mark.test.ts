import { afterEach, describe, expect, it, vi } from "vitest";
import { limits } from "../../../../protocol";
import { createDeviceLostHandler, createFlowErrorHandler } from "../../errors/handlers";
import { createLogSink } from "../../records/sink";
import { fakeSeams, started } from "../fixtures/scope";

/** The parts of a started collector. */
type Parts = ReturnType<typeof started>;

/**
 * A page whose `error` and `unhandledrejection` the collector listens to.
 *
 * @param parts - The collector.
 * @returns Fires an event with the thrown value on the page.
 */
const pageOf = (parts: Parts) => {
  const page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  parts.kit.errors.listen();
  return (type: "error" | "unhandledrejection", value: unknown) => {
    const field = type === "error" ? "error" : "reason";
    page.dispatchEvent(Object.assign(new Event(type), { [field]: value }));
  };
};

/**
 * The names of the error records of a run.
 *
 * @param parts - The collector.
 * @returns The names, in order.
 */
const errorsOf = (parts: Parts) =>
  parts.state.records.buffer.map(({ name }) => name).filter(name => name.startsWith("error."));

/**
 * The status the next start gives the session, killed on screen as it is now.
 *
 * @param parts - The killed run.
 * @returns The status of the late `session.end`.
 */
const statusAfterKill = (parts: Parts) => started(parts.fake).state.records.buffer[0]?.a.status;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("errors: which error marks the session", () => {
  // Bug: a session in which the game caught a failure and went on, killed later on screen, is
  // counted as ended by an unhandled error.
  it.each<{ kind: string; name: string; happen: (parts: Parts) => void }>([
    {
      kind: "a caught logged error",
      name: "error.exception",
      happen: ({ scope, kit }) => {
        createLogSink(scope, kit).write({
          level: "error",
          event: "ui:root-failed",
          data: { error: new Error("x is undefined") },
          ts: 0
        });
      }
    },
    {
      kind: "a rolled back flow error",
      name: "error.flow",
      happen: ({ scope, kit }) => {
        createFlowErrorHandler(
          scope,
          kit
        )({ path: "board/merge", error: new Error("bad"), rolledBackTo: "board", retry: true });
      }
    },
    {
      kind: "a recovered GPU loss",
      name: "error.gpu-lost",
      happen: ({ scope, kit }) => {
        const lost = createDeviceLostHandler(scope, kit);
        const reason = "device-lost";
        lost({ reason, action: "push", reasons: [reason], paused: true, resumed: false });
        lost({ reason, action: "pop", reasons: [], paused: false, resumed: true });
      }
    }
  ])("$kind is recorded, and a kill on screen after it reads abnormal", ({ name, happen }) => {
    const parts = started(fakeSeams());
    happen(parts);

    expect(errorsOf(parts)).toEqual([name]);
    expect(statusAfterKill(parts)).toBe("abnormal");
  });

  // Bug: a session with an error nobody caught is no longer told from one without.
  it.each(["error", "unhandledrejection"] as const)("an uncaught %s marks it: unhandled", type => {
    const parts = started(fakeSeams());
    pageOf(parts)(type, new Error("boom"));

    expect(statusAfterKill(parts)).toBe("unhandled");
  });

  // Bug: the same error was caught first, so its uncaught repeat only counts, makes no record and
  // leaves no mark. Or every repeat writes the note, a storage write a frame in a broken loop.
  it("an uncaught error marks it, once, also when the flow caught the same error before", () => {
    const parts = started(fakeSeams());
    const error = new Error("boom");
    parts.kit.errors.record("error.flow", error, true);
    const fire = pageOf(parts);
    const set = vi.spyOn(parts.scope.seams.storage, "set");
    fire("error", error);
    fire("error", error);

    expect(set).toHaveBeenCalledTimes(1);
    expect(errorsOf(parts)).toEqual(["error.flow"]);
    expect(statusAfterKill(parts)).toBe("unhandled");
  });

  // Bug: caught errors fill the cap of distinct errors, and the uncaught one past it is dropped
  // without a mark.
  it("an uncaught error past the cap of distinct errors still marks it", () => {
    const parts = started(fakeSeams());
    for (let index = 0; index < limits.errors; index += 1) {
      parts.kit.errors.record("error.flow", new Error(`caught ${index}`), true);
    }
    pageOf(parts)("error", new Error("boom"));

    expect(errorsOf(parts)).not.toContain("error.exception");
    expect(statusAfterKill(parts)).toBe("unhandled");
  });
});

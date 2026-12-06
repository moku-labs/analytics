import { describe, expect, it, vi } from "vitest";
import { drain, setup } from "../fixtures/scope";

describe("guard", () => {
  // Bug: a throw escapes into the game, or the plugin keeps failing forever.
  it("guard: three failures blow the fuse", () => {
    const { kit, state, log } = setup();
    state.core.on = true;
    const removed = vi.fn();
    state.core.disposers.push(removed);
    const boom = kit.guard.wrap("boom", () => {
      throw new Error("plugin bug");
    });

    expect(() => boom()).not.toThrow();
    expect(() => boom()).not.toThrow();
    expect(state.core.on).toBe(true);
    expect(() => boom()).not.toThrow();

    expect(state.guard.failures).toBe(3);
    expect(state.core.dropped).toBe(3);
    expect(state.core.on).toBe(false);
    expect(removed).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledOnce();
    const later = vi.fn();
    kit.guard.wrap("later", later)();
    expect(later).not.toHaveBeenCalled();
  });

  // Bug: a rejected promise of the plugin becomes an unhandled rejection the game sees.
  it("a rejected promise counts as one failure and is marked as the plugin's own", async () => {
    const { kit, state } = setup();
    const failure = new Error("send broke");
    const result = kit.guard.wrap("send", () => Promise.reject(failure))();

    await drain();
    await expect(result).resolves.toBeUndefined();
    expect(state.guard.failures).toBe(1);
    expect(state.guard.own.has(failure)).toBe(true);
  });

  // Bug: status stops answering after the fuse, so the editor cannot see that it blew.
  it("read runs after the fuse and gives the fallback on a throw", () => {
    const { kit, state } = setup();
    state.guard.failures = 3;

    expect(
      kit.guard.read(
        "status",
        () => 7,
        () => 0
      )
    ).toBe(7);
    expect(
      kit.guard.read(
        "status",
        () => {
          throw new Error("x");
        },
        () => 0
      )
    ).toBe(0);
  });
});

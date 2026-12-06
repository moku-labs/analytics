// The pieces of delta S1 that need no database: the budget of a run (`left`, `stopNote`,
// `rotated`, `resolveLimit`), `more` of retention with a bound of 0, the input of `projects.run`,
// and a remembered miss that `projects.drop` clears.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hourlyCalls,
  left,
  nightCalls,
  resolveLimit,
  rotated,
  runMs,
  type Spent,
  stopNote
} from "../../bounds";
import { createProjectsApi } from "../../projects/api";
import { isRunInput } from "../../read/input";
import { playersMore } from "../../retention/api";
import type { ServerContext } from "../../types";

afterEach(() => {
  vi.useRealTimers();
});

/** A spent budget at a fixed time. */
function spentOf(calls: number, limit = 50): Spent {
  return { started: Date.now(), calls, limit };
}

describe("bounds: the budget of a run", () => {
  // Catches a budget that lets a call pass the limit, or never stops on time.
  it("left holds while the calls fit and the wall time is under runMs; stopNote says which ran out", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T03:00:00Z"));
    const spent = spentOf(47);
    expect(left(spent, 3)).toBe(true);
    expect(left(spent, 4)).toBe(false);
    expect(stopNote(spent)).toBe("calls");
    vi.setSystemTime(Date.now() + runMs);
    expect(left(spentOf(0), 1)).toBe(true);
    expect(left(spent, 1)).toBe(false);
    expect(stopNote(spent)).toBe("time");
  });

  // Catches a rotation that does not move, or loses or repeats a game.
  it("rotated starts one game later each interval and keeps every game once", () => {
    const games = ["a", "b", "c"];
    expect(rotated(games, 0, 10)).toEqual(["a", "b", "c"]);
    expect(rotated(games, 10, 10)).toEqual(["b", "c", "a"]);
    expect(rotated(games, 25, 10)).toEqual(["c", "a", "b"]);
    expect(rotated([], 25, 10)).toEqual([]);
  });

  // Catches a resolve that eats the calls of the games still to start or of an open night.
  it("rollup.hourly: nightReserve lowers the resolve limit, and so do the games still to start", () => {
    const spent = spentOf(3);
    const alone = resolveLimit(spent, 0, 0);
    expect(alone).toBe(Math.floor((50 - 3 - 3) / 6));
    expect(resolveLimit(spent, 0, nightCalls)).toBeLessThan(alone);
    expect(resolveLimit(spent, 2, 0)).toBe(Math.floor((50 - 3 - 3 - 2 * hourlyCalls) / 6));
    expect(resolveLimit(spentOf(49), 3, nightCalls)).toBe(0);
  });
});

describe("retention: more", () => {
  const terms = { firstMonth: "2025-11", month25: "2024-11", rest: 0, term: 0 };

  // Catches `more` that is always true once the tenth is used: a bound of 0 took "all of it".
  it("retention: a statement with a bound of 0 does not make more true", () => {
    expect(playersMore(terms, [0, 0, 0, 0])).toBe(false);
    expect(playersMore({ ...terms, rest: 5, term: 5 }, [0, 5, 0, 0])).toBe(true);
    expect(playersMore({ ...terms, rest: 5, term: 5 }, [0, 4, 0, 0])).toBe(false);
  });
});

describe("projects.run: the input", () => {
  // Catches a run of an unknown kind, of nothing, or of one kind twice in one request.
  it("isRunInput takes one to four distinct kinds and nothing else", () => {
    expect(isRunInput({ project: "mm7k2", kinds: ["hourly"] })).toBe(true);
    expect(
      isRunInput({ project: "mm7k2", kinds: ["forget", "retention", "daily", "hourly"] })
    ).toBe(true);
    expect(isRunInput({ project: "mm7k2", kinds: [] })).toBe(false);
    expect(isRunInput({ project: "mm7k2", kinds: ["hourly", "hourly"] })).toBe(false);
    expect(isRunInput({ project: "mm7k2", kinds: ["weekly"] })).toBe(false);
    expect(isRunInput({ project: "mm7k2", kind: "hourly" })).toBe(false);
    expect(isRunInput({ kinds: ["hourly"] })).toBe(false);
  });
});

/** A projects module over a fake shared database that has no row, counting its batches. */
function missingProjects() {
  const reads = { batches: 0 };
  const statement = { bind: () => statement };
  const database = {
    prepare: () => statement,
    batch: async () => {
      reads.batches += 1;
      return [{ results: [] }, { results: [] }];
    }
  };
  const ctx = {
    config: { shared: "shared", projects: { mm7k2: { database: "game" } } },
    state: { projects: new Map(), misses: new Map() },
    require: () => ({ use: () => ({ prepare: () => database }) })
  } as unknown as ServerContext;
  return { projects: createProjectsApi(ctx), reads };
}

describe("projects: a remembered miss", () => {
  // Catches a `drop` that clears the cached row but leaves the miss: a project made by the CLI
  // and then dropped by an admin write would stay unknown for 60 s.
  it("projects.drop clears a remembered miss, so the next lookup reads again", async () => {
    const { projects, reads } = missingProjects();
    const env = {} as never;
    expect(await projects.lookup(env, "mm7k2")).toBeUndefined();
    expect(await projects.lookup(env, "mm7k2")).toBeUndefined();
    expect(reads.batches).toBe(1);
    expect(projects.known("mm7k2")).toBe(true);
    projects.drop("mm7k2");
    expect(projects.known("mm7k2")).toBe(false);
    await projects.lookup(env, "mm7k2");
    expect(reads.batches).toBe(2);
  });
});

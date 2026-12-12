// The stale-bench guard of `harness.ts`: all tests of a file share one pair of databases and every
// `bench()` empties them, so a test that timed out and keeps running must not write into what the
// next test just reset.
import { expect, it } from "vitest";
import { at, bench, rows } from "./harness";

const mark = "INSERT INTO counters (day, name, value) VALUES ('2026-12-01', 'stale', 1)";

// Catches a bench that stays writable after the next test's bench has reset the databases: a
// timed-out test would then add rows to the tables of a test that asserts exact contents.
it("a bench of an earlier test refuses every write, and the tables of the newer bench stay as they are", async () => {
  const name = expect.getState().currentTestName ?? "";
  const one = await bench();
  const counted = one.env.DB_GAME as D1Database;
  // Prepared while the bench was live: its `run` comes after the next test has started.
  const pending = counted.prepare(mark);
  // The next test starts.
  expect.setState({ currentTestName: `${name} (the next test)` });
  try {
    const two = await bench();
    await two.game.exec("INSERT INTO counters (day, name, value) VALUES ('2026-12-01', 'mine', 1)");
    await expect(pending.run()).rejects.toThrow("stale bench");
    expect(() => counted.prepare(mark)).toThrow("stale bench");
    await expect(counted.batch([])).rejects.toThrow("stale bench");
    await expect(counted.exec(mark)).rejects.toThrow("stale bench");
    expect(() => one.game.prepare(mark)).toThrow("stale bench");
    expect(() => one.game.exec(mark)).toThrow("stale bench");
    expect(() => one.game.batch([])).toThrow("stale bench");
    expect(await rows(two.game, "SELECT name FROM counters")).toEqual([{ name: "mine" }]);
    expect(two.tally.written).toBe(0);
    // The newer bench itself still writes through its counted binding.
    await (two.env.DB_GAME as D1Database).prepare(mark).run();
    expect(await rows(two.game, "SELECT name FROM counters ORDER BY name")).toEqual([
      { name: "mine" },
      { name: "stale" }
    ]);
  } finally {
    expect.setState({ currentTestName: name });
  }
});

// Catches a stale builder that moves the faked clock of the test now running: a timed-out test
// resumes after an in-flight `exec`, calls `at(...)`, and the newer test reads the wrong day. The
// builders call `alive()` first, so it must throw once the next test has started.
it("a bench of an earlier test refuses at(), and the clock set by the newer test stays", async () => {
  const name = expect.getState().currentTestName ?? "";
  const one = await bench();
  expect.setState({ currentTestName: `${name} (the next test)` });
  try {
    const two = await bench();
    two.alive();
    at("2026-12-05T10:00:00Z");
    // What a builder of the earlier test does when it resumes.
    const staleBuilder = () => {
      one.alive();
      at("2026-01-01T00:00:00Z");
    };
    expect(staleBuilder).toThrow("stale bench");
    expect(new Date().toISOString()).toBe("2026-12-05T10:00:00.000Z");
  } finally {
    expect.setState({ currentTestName: name });
  }
});

// Catches a guard that goes stale at the next `bench()` call instead of the next test: a test that
// builds two benches and uses both would throw.
it("two benches built by one test are both live", async () => {
  const one = await bench();
  const two = await bench();
  const first = await (one.env.DB_GAME as D1Database)
    .prepare("SELECT 1 AS one")
    .first<number>("one");
  const second = await (two.env.DB_GAME as D1Database)
    .prepare("SELECT 2 AS two")
    .first<number>("two");
  expect([first, second]).toEqual([1, 2]);
});

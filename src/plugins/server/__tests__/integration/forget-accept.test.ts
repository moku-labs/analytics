// `POST /v1/forget/{project}` (delta spec A1, A2): the layers, the one batch of the request, the cap
// of `deletes.requests` inside it, and the answer that never tells a known id from an unknown one.
import { describe, expect, it } from "vitest";
import { sign } from "../../../../protocol";
import {
  counterOf,
  forget,
  forgetBody,
  forgetRequest,
  heldEnv,
  heldOf,
  holds,
  keepingExec,
  nothing,
  pick,
  raceBefore
} from "./forget-kit";
import {
  at,
  type Bench,
  bench,
  packet,
  playerA,
  playerB,
  playerC,
  project,
  record,
  rows,
  send
} from "./harness";

const today = "2026-12-05";

/** Player A has one packet on 12-05; the clock is then 10:05. */
async function knownA(options: Parameters<typeof bench>[0] = {}): Promise<Bench> {
  const test = await bench(options);
  at("2026-12-05T10:00:00Z");
  await send(test, packet("p-a-1", playerA));
  at("2026-12-05T10:05:00Z");
  return test;
}

/** Sets today's `deletes.requests` counter. */
async function requestsUsed(test: Bench, value: number): Promise<void> {
  await test.game
    .prepare(
      "INSERT INTO counters (day, name, value) VALUES (?, 'deletes.requests', ?) ON CONFLICT (day, name) DO UPDATE SET value = excluded.value"
    )
    .bind(today, value)
    .run();
}

/** The rows written and read while `work` runs. */
async function costOf(test: Bench, work: () => Promise<unknown>) {
  const written = test.tally.written;
  const read = test.tally.read;
  await work();
  return { written: test.tally.written - written, read: test.tally.read - read };
}

describe("forget: the request", { timeout: 30_000 }, () => {
  // Catches a request that leaves the players row, a counter that misses its row, and a repeat
  // that writes again; also that the route is in `gameEndpoints()`.
  it("forget: a signed request deletes the players row, answers taken and writes the measured rows (the two and the counters); a repeat writes 0", async () => {
    const test = await knownA();
    const body = forgetBody(playerA);
    const request = forgetRequest(body);
    const first = await costOf(test, async () => {
      const response = await test.app.server.handle(request, heldEnv(test), test.exec);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ taken: true });
    });
    // Measured: the forget row, the players delete, `deletes.requests` and `deletes.rows`.
    expect(first.written).toBe(4);
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 0, forget: 1, packets: 1 });
    expect(await counterOf(test.game, today, "deletes.requests")).toBe(1);
    expect(await counterOf(test.game, today, "deletes.rows")).toBe(4);
    const repeat = await costOf(test, async () => {
      expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
    });
    expect(repeat.written).toBe(0);
    expect(await counterOf(test.game, today, "deletes.requests")).toBe(1);
  });

  // Catches an id oracle (another answer for an unknown id), a write for an invented id, a scan
  // where point lookups do, and a run started for nothing.
  it("forget: an unknown id answers taken, writes 0 rows, reads only point lookups and starts no run", async () => {
    const test = await knownA();
    const { exec, kept } = keepingExec();
    await forget(test, playerB, { exec });
    const cost = await costOf(test, async () => {
      expect(await pick(forget(test, playerC, { exec }), "body")).toEqual({ taken: true });
    });
    // Measured: the batch's point lookups by key, one a day of `player_days` (the 32 days kept and
    // the day after) and those of `players`, `forget` and `counters` (the layer's read of the
    // counter is a `first()`, which the tally does not see). A scan of a table would read more.
    expect(cost).toEqual({ written: 0, read: 33 });
    expect(kept).toEqual([]);
    expect(await rows(test.game, "SELECT * FROM forget")).toEqual([]);
  });

  // Catches a layer that writes before it refuses, or that is skipped.
  it("forget refusals: 413, 404, 401, 429, 400 each with nothing written, and a paused project is 404", async () => {
    let allowed = true;
    const test = await knownA({ allow: () => allowed });
    const cases: [number, () => Promise<{ status: number }>][] = [
      [413, () => forget(test, playerA, { raw: `${forgetBody(playerA)}${" ".repeat(220)}` })],
      [404, () => forget(test, playerA, { path: "/v1/forget/zz9zz" })],
      [401, () => forget(test, playerA, { sig: sign("not-the-key", forgetBody(playerA)) })],
      [
        429,
        async () => {
          allowed = false;
          const answer = await forget(test, playerA);
          allowed = true;
          expect(answer.body).toEqual({});
          return answer;
        }
      ],
      [400, () => forget(test, playerA, { raw: JSON.stringify({ v: 2, player: playerA }) })],
      [400, () => forget(test, playerA, { raw: JSON.stringify({ v: 1, player: "short" }) })],
      [400, () => forget(test, playerA, { raw: "not json" })]
    ];
    for (const [status, call] of cases) {
      const cost = await costOf(test, async () => {
        expect(await pick(call(), "status")).toBe(status);
      });
      expect(cost.written).toBe(0);
    }
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 1, forget: 0 });
    const paused = await bench({ status: "paused" });
    const cost = await costOf(paused, async () => {
      expect(await pick(forget(paused, playerA), "status")).toBe(404);
    });
    expect(cost.written).toBe(0);
  });

  // Catches a thrown D1 error reaching the game, or an answer that says taken for nothing written.
  it("forget: a D1 error answers taken false with quietHours 1", async () => {
    const test = await knownA();
    await forget(test, playerC);
    test.tally.fail = true;
    const answer = await forget(test, playerA);
    test.tally.fail = false;
    expect(answer).toMatchObject({ status: 200, body: { taken: false, quietHours: 1 } });
  });

  // Catches a cap checked only in the layer (a stale read lets one more through) or a players row
  // deleted without the forget row that finishes the work.
  it("forget: a known id asked past the day's requests keeps its players row, gets no forget row and answers taken false", async () => {
    const test = await knownA();
    // Budget 20 000: a tenth is 2 000, a third of it 666 requests a day. The layer reads the
    // counter below the cap; another request takes the last one before this batch runs.
    await requestsUsed(test, 665);
    raceBefore(
      test,
      call => holds(call, "INTO forget"),
      () =>
        test.game.prepare("UPDATE counters SET value = 666 WHERE name = 'deletes.requests'").run()
    );
    const answer = await forget(test, playerA);
    expect(answer.body).toEqual({ taken: false, quietHours: 14 });
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 1, forget: 0 });
  });

  // Catches two requests that both pass the fast refusal and both insert: the counter must move in
  // the batch of the row it counts.
  it("forget: two requests sent together at one below the cap leave one forget row and the counter at the cap", async () => {
    const test = await knownA({ budget: 300 });
    await send(test, packet("p-b-1", playerB));
    // budget 300: a tenth is 30, a third of it 10 requests a day.
    await requestsUsed(test, 9);
    const answers = await Promise.all([forget(test, playerA), forget(test, playerB)]);
    expect(answers.map(answer => answer.body.taken).toSorted()).toEqual([false, true]);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM forget")).toEqual([{ n: 1 }]);
    expect(await counterOf(test.game, today, "deletes.requests")).toBe(10);
  });

  // Catches a run started by a request that changed nothing.
  it("forget: a repeat while the forget row exists starts no run", async () => {
    const test = await knownA();
    const { exec, kept } = keepingExec();
    await forget(test, playerA, { exec });
    expect(kept).toHaveLength(1);
    expect(await pick(forget(test, playerA, { exec }), "body")).toEqual({ taken: true });
    expect(kept).toHaveLength(1);
  });

  // Catches a rate-limit layer that refuses when the app configured no binding.
  it("forget: with no rate-limit binding configured a request is taken", async () => {
    const test = await knownA();
    expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
  });

  // Catches a retired key that still verifies a request.
  it("forget: a request signed with a retired key is 401", async () => {
    const test = await knownA();
    await test.shared
      .prepare("UPDATE projects SET keys = ? WHERE project = ?")
      .bind(
        JSON.stringify([
          { key: "old-key", createdAt: "2026-11-01", retiredAt: "2026-12-01" },
          { key: "k3y-of-the-test-project", createdAt: "2026-12-01" }
        ]),
        project
      )
      .run();
    const app = test.newApp();
    const answer = await forget(test, playerA, { app, sig: sign("old-key", forgetBody(playerA)) });
    expect(answer.status).toBe(401);
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 1, forget: 0 });
  });

  // Catches an answer that echoes the id the game sent.
  it("forget: no answer of the endpoint holds the id", async () => {
    let allowed = true;
    const test = await knownA({ allow: () => allowed });
    const texts: string[] = [];
    const keep = async (call: Promise<{ text: string }>) => {
      texts.push(await pick(call, "text"));
    };
    await keep(forget(test, playerA));
    await keep(forget(test, playerC));
    await keep(forget(test, playerA, { sig: sign("x", forgetBody(playerA)) }));
    await keep(forget(test, playerA, { raw: JSON.stringify({ v: 1, player: `${playerA}x` }) }));
    allowed = false;
    await keep(forget(test, playerB));
    allowed = true;
    await requestsUsed(test, 10_000);
    await send(test, packet("p-b-1", playerB));
    await keep(forget(test, playerB));
    test.tally.fail = true;
    await keep(forget(test, playerB));
    test.tally.fail = false;
    expect(texts).toHaveLength(7);
    for (const text of texts) {
      for (const id of [playerA, playerB, playerC]) expect(text).not.toContain(id);
    }
  });

  // Catches a cap of `floor(tenth / 3)` with no floor of one: a small game could never forget.
  it("forget: a project with a budget under 30 still takes one request a day", async () => {
    const test = await knownA({ budget: 20 });
    await send(test, packet("p-b-1", playerB));
    expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
    expect(await pick(forget(test, playerB), "body")).toEqual({ taken: false, quietHours: 14 });
    expect(await counterOf(test.game, today, "deletes.requests")).toBe(1);
  });

  // Catches intake gated by `deletes.rows`: the nightly run must never make the server refuse.
  it("forget: past the day's requests a new one answers taken false with quietHours and writes nothing, and with deletes.rows used up by the nightly run a request is still taken", async () => {
    const test = await knownA({ budget: 300 });
    await send(test, packet("p-b-1", playerB));
    await test.game
      .prepare("INSERT INTO counters (day, name, value) VALUES (?, 'deletes.rows', 1000)")
      .bind(today)
      .run();
    expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
    await requestsUsed(test, 10);
    const cost = await costOf(test, async () => {
      expect(await pick(forget(test, playerB), "body")).toEqual({ taken: false, quietHours: 14 });
    });
    expect(cost.written).toBe(0);
    expect(await heldOf(test.game, playerB)).toMatchObject({ players: 1, forget: 0 });
  });

  // Catches a forget row for an id the server cannot prove it holds (no players row): its
  // quarantined bodies go with the quarantine's own term.
  it("forget: an id whose packets were all quarantined answers taken and leaves no forget row", async () => {
    const test = await knownA();
    const odd = packet("p-c-1", playerC, { records: [record("shop.opened")] });
    const sent = await send(test, odd);
    expect(sent.body.status).toBe("quarantined");
    expect(await pick(forget(test, playerC), "body")).toEqual({ taken: true });
    expect(await heldOf(test.game, playerC)).toEqual({ ...nothing, quarantine: 1 });
  });
});

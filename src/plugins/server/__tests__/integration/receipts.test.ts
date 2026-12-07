// The receipts module on the real local D1 of the harness, with fake store calls: the four
// verdicts, the day's budget, the 30-day rule (delta spec H), the layers in the order of contract
// 02, and the nightly delete inside the shared tenth (delta spec C).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sign } from "../../../../protocol";
import type { Verifiers } from "../../receipts/api";
import {
  apps,
  at,
  type Bench,
  bench,
  packet,
  project,
  projectKey,
  rows,
  rowsOf,
  send
} from "./harness";

const store = vi.hoisted(() => ({
  apple: vi.fn<Verifiers["apple"]>(),
  google: vi.fn<Verifiers["google"]>()
}));
vi.mock("../../receipts/apple", () => ({ verifyApple: store.apple }));
vi.mock("../../receipts/google", () => ({ verifyGoogle: store.google }));

const now = "2026-12-05T10:00:00Z";
const day = (iso: string) => Date.parse(iso);
const bought = day("2026-12-04T09:00:00Z");

beforeEach(() => {
  store.apple.mockReset();
  store.google.mockReset();
});

/** A receipt request signed with the project key, or with `sig`. */
function receiptRequest(
  body: unknown,
  options: { sig?: string; path?: string; headers?: Record<string, string> } = {}
): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const sig = options.sig ?? sign(projectKey, text);
  return new Request(
    `https://analytics.test${options.path ?? `/v1/receipt/${project}`}?sig=${sig}`,
    {
      method: "POST",
      headers: { "content-type": "text/plain;charset=UTF-8", ...options.headers },
      body: text
    }
  );
}

/** One call of `receipts.check`, the answer parsed. */
async function check(
  test: Bench,
  body: unknown,
  options: Parameters<typeof receiptRequest>[1] = {}
) {
  const response = await test.app.analytics.receipts.check(test.env, receiptRequest(body, options));
  const parsed: Record<string, unknown> = await response.json();
  return { status: response.status, headers: response.headers, body: parsed };
}

/** The body a check answers with. */
async function answerOf(test: Bench, body: unknown): Promise<Record<string, unknown>> {
  const answer = await check(test, body);
  return answer.body;
}

const apple = (proof = "proof-1") => ({ store: "apple", product: "pack.small", proof });

describe("receipts", () => {
  // Catches a verdict taken from the wrong place (the first check `duplicate`, the second `valid`),
  // a purchase id stored in the clear, a counter that is not the verdict's, and a check that costs
  // more rows than its receipt row and its day's counter.
  it("receipts: valid, duplicate, invalid, unverified each from a fake store", async () => {
    const test = await bench();
    at(now);
    const confirmed = { verdict: "valid", purchase: "abc", purchasedAt: bought } as const;
    store.apple.mockResolvedValue(confirmed);
    let answer: Awaited<ReturnType<typeof check>> | undefined;
    const first = await rowsOf(test, async () => {
      answer = await check(test, apple());
    });
    expect(answer?.status).toBe(200);
    expect(answer?.body).toEqual({ verdict: "valid" });
    expect(answer?.headers.get("access-control-allow-origin")).toBe("*");
    expect(first).toBe(2);
    expect(store.apple).toHaveBeenCalledWith("proof-1", { apps, product: "pack.small" });
    expect(await rows(test.game, "SELECT * FROM receipts")).toEqual([
      {
        // SHA-256 of "abc", base64url: the id itself is not stored.
        purchase: "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
        store: "apple",
        product: "pack.small",
        verdict: "valid",
        day: "2026-12-04",
        seen: 1
      }
    ]);

    const second = await rowsOf(test, async () => {
      answer = await check(test, apple("proof-2"));
    });
    expect(answer?.body).toEqual({ verdict: "duplicate" });
    expect(second).toBe(2);
    expect(await rows(test.game, "SELECT verdict, seen FROM receipts")).toEqual([
      { verdict: "duplicate", seen: 2 }
    ]);

    store.apple.mockResolvedValue({ verdict: "invalid" });
    const third = await rowsOf(test, async () => {
      answer = await check(test, apple("proof-3"));
    });
    expect(answer?.body).toEqual({ verdict: "invalid" });
    expect(third).toBe(1);

    store.apple.mockResolvedValue({ verdict: "unverified" });
    const fourth = await rowsOf(test, async () => {
      answer = await check(test, apple("proof-4"));
    });
    expect(answer?.body).toEqual({ verdict: "unverified" });
    expect(fourth).toBe(1);

    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 1 }]);
    expect(
      await rows(
        test.game,
        "SELECT name, value FROM counters WHERE name LIKE 'receipts.%' ORDER BY name"
      )
    ).toEqual([
      { name: "receipts.duplicate", value: 1 },
      { name: "receipts.invalid", value: 1 },
      { name: "receipts.unverified", value: 1 },
      { name: "receipts.valid", value: 1 }
    ]);
  });

  // Catches a key made of the product or the proof instead of the store's purchase id: two
  // purchases of one product would be one row, the second a false `duplicate`.
  it("receipts: two purchases of one product are two rows, both valid", async () => {
    const test = await bench();
    at(now);
    store.apple.mockResolvedValueOnce({ verdict: "valid", purchase: "abc", purchasedAt: bought });
    store.apple.mockResolvedValueOnce({ verdict: "valid", purchase: "abd", purchasedAt: bought });
    expect(await answerOf(test, apple("proof-1"))).toEqual({ verdict: "valid" });
    expect(await answerOf(test, apple("proof-1"))).toEqual({ verdict: "valid" });
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 2 }]);
  });

  // Catches a budget that is not enforced, one that counts only valid checks, one that still asks
  // the store or writes past it, and one that does not start again the next day.
  it("receipts: past limits.receipts the answer is unverified and nothing is stored", async () => {
    const test = await bench({ limits: { receipts: 2 } });
    at(now);
    store.apple.mockResolvedValueOnce({ verdict: "valid", purchase: "t-1", purchasedAt: bought });
    store.apple.mockResolvedValueOnce({ verdict: "invalid" });
    expect(await answerOf(test, apple())).toEqual({ verdict: "valid" });
    expect(await answerOf(test, apple())).toEqual({ verdict: "invalid" });
    store.apple.mockResolvedValue({ verdict: "valid", purchase: "t-3", purchasedAt: bought });
    let answer: Awaited<ReturnType<typeof check>> | undefined;
    const written = await rowsOf(test, async () => {
      answer = await check(test, apple());
    });
    expect(answer?.status).toBe(200);
    expect(answer?.body).toEqual({ verdict: "unverified" });
    expect(written).toBe(0);
    expect(store.apple).toHaveBeenCalledTimes(2);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 1 }]);
    // The budget is the day's: the next UTC day it starts again.
    at("2026-12-06T00:00:05Z");
    expect(await answerOf(test, apple())).toEqual({ verdict: "valid" });
    expect(store.apple).toHaveBeenCalledTimes(3);
  });

  // Catches a window that reads the purchase date from the body, one off by a day on either side,
  // and a stale proof that still writes a row or a counter. The store is asked first (H).
  it("receipts: a purchase 31 days old is unverified and stores no receipt, one 30 days old is checked", async () => {
    const test = await bench();
    at(now);
    store.apple.mockResolvedValue({
      verdict: "valid",
      purchase: "old",
      purchasedAt: day("2026-11-04T12:00:00Z")
    });
    let answer: Awaited<ReturnType<typeof check>> | undefined;
    // The game's body cannot move the date: a `purchasedAt` it sends is not read.
    const written = await rowsOf(test, async () => {
      answer = await check(test, { ...apple(), purchasedAt: day(now) });
    });
    expect(answer?.body).toEqual({ verdict: "unverified" });
    // The check is counted as an unverified one: one counter row, and no receipt row.
    expect(written).toBe(1);
    expect(store.apple).toHaveBeenCalledTimes(1);
    expect(await rows(test.game, "SELECT * FROM receipts")).toEqual([]);
    expect(await rows(test.game, "SELECT name, value FROM counters")).toEqual([
      { name: "receipts.unverified", value: 1 }
    ]);

    store.apple.mockResolvedValue({
      verdict: "valid",
      purchase: "edge",
      purchasedAt: day("2026-11-05T00:00:00Z")
    });
    expect(await answerOf(test, apple())).toEqual({ verdict: "valid" });
    expect(await rows(test.game, "SELECT day FROM receipts")).toEqual([{ day: "2026-11-05" }]);
  });

  // Catches a valid proof of a stale purchase that is answered without being counted: every replay
  // would cost a store call and never move the day's receipt budget.
  it("receipts: replays of a valid proof past the 30 days close the day's budget like any other check", async () => {
    const test = await bench({ limits: { receipts: 2 } });
    at(now);
    store.apple.mockResolvedValue({
      verdict: "valid",
      purchase: "old",
      purchasedAt: day("2026-11-04T12:00:00Z")
    });
    for (let index = 0; index < 3; index += 1) {
      expect(await answerOf(test, apple())).toEqual({ verdict: "unverified" });
    }
    // The third replay met the closed budget: it asked no store.
    expect(store.apple).toHaveBeenCalledTimes(2);
    expect(await rows(test.game, "SELECT name, value FROM counters")).toEqual([
      { name: "receipts.unverified", value: 2 }
    ]);
    expect(await rows(test.game, "SELECT * FROM receipts")).toEqual([]);
  });

  // Catches a delete that is not by purchase day, one a day early or late, and rows past the
  // tenth: the nightly delete is the last of the one shared tenth, after players and issues.
  it("receipts: a row 31 days old is deleted by the nightly run and one 30 days old stays", async () => {
    const test = await bench();
    const insert = test.game.prepare(
      "INSERT INTO receipts (purchase, store, product, verdict, day, seen) VALUES (?, 'apple', 'pack.small', 'valid', ?, 1)"
    );
    await test.game.batch([
      insert.bind("r-31", "2026-11-04"),
      insert.bind("r-30", "2026-11-05"),
      insert.bind("r-1", "2026-12-04")
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const left = await rows<{ purchase: string }>(
      test.game,
      "SELECT purchase FROM receipts ORDER BY day"
    );
    expect(left.map(row => row.purchase)).toEqual(["r-30", "r-1"]);
    const [counter] = await rows<{ value: number }>(
      test.game,
      "SELECT value FROM counters WHERE name = 'deletes.rows'"
    );
    // The one receipt row and the counter's own row.
    expect(counter?.value).toBe(2);
  });

  // Catches receipts with a tenth of their own beside the players' and the issues', and receipts
  // that go before the players: 4 players take 4 rows of the tenth of 10, the receipts the other 6.
  it("receipts: the nightly delete takes what players and issues left of the one tenth", async () => {
    const test = await bench({ budget: 100 });
    const player = test.game.prepare(
      "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, '2025-06-01', '2025-W23', '1.0.0', 'web', '', '2025-08')"
    );
    const receipt = test.game.prepare(
      "INSERT INTO receipts (purchase, store, product, verdict, day, seen) VALUES (?, 'apple', 'pack.small', 'valid', '2026-10-01', 1)"
    );
    await test.game.batch([
      ...Array.from({ length: 4 }, (_, index) => player.bind(`idle-${index}`)),
      ...Array.from({ length: 10 }, (_, index) => receipt.bind(`old-${index}`))
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT player FROM players")).toEqual([]);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 4 }]);
    const [counter] = await rows<{ value: number }>(
      test.game,
      "SELECT value FROM counters WHERE name = 'deletes.rows'"
    );
    expect(counter?.value).toBe(4 + 6 + 1);
    // The tenth is spent for the day: the same day again deletes no receipt.
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 4 }]);
  });

  // Catches a layer out of order (the cheapest refusal must come first), a refusal that writes or
  // asks a store, and a refusal without the CORS header the packaged page needs.
  it("receipts: each refusal has its code, comes in the order of contract 02 and writes nothing", async () => {
    let allowed = true;
    const test = await bench({ allow: () => allowed });
    at(now);
    const refusal = async (body: unknown, options: Parameters<typeof receiptRequest>[1] = {}) => {
      const answer = await check(test, body, options);
      expect(answer.headers.get("access-control-allow-origin")).toBe("*");
      return answer.status;
    };
    const before = test.tally.written;
    expect(await refusal({ ...apple(), proof: "x".repeat(48_001) })).toBe(413);
    expect(await refusal(apple(), { path: "/v1/receipt/nope" })).toBe(404);
    expect(await refusal(apple(), { path: "/v1/receipt/nope", sig: "AAAA" })).toBe(404);
    expect(await refusal(apple(), { sig: "AAAA" })).toBe(401);
    expect(await refusal("not json")).toBe(400);
    expect(await refusal({ ...apple(), store: "windows" })).toBe(400);
    expect(await refusal({ ...apple(), product: "bad name!" })).toBe(400);
    expect(await refusal({ ...apple(), proof: "" })).toBe(400);
    expect(await refusal([apple()])).toBe(400);
    allowed = false;
    const limited = await check(test, apple());
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ error: "rate-limit" });
    expect(limited.headers.get("retry-after")).toBe("60");
    // The signature comes before the rate limit and the rate limit before the body's shape.
    expect(await refusal(apple(), { sig: "AAAA" })).toBe(401);
    expect(await refusal("not json")).toBe(429);
    expect(test.tally.written - before).toBe(0);
    expect(store.apple).not.toHaveBeenCalled();
    const paused = await bench({ status: "paused" });
    const pausedAnswer = await check(paused, apple());
    expect(pausedAnswer.status).toBe(404);
  });

  // Catches a store that throws, rejects or throws at once taking the endpoint down (the game
  // already granted the purchase), the proof or the store's error reaching a log or a table, and
  // a failure logged on every request.
  it("receipts: a store that throws or rejects answers unverified, counts it and never logs the proof", async () => {
    const test = await bench();
    at(now);
    const proof = "eyJ-secret-proof";
    store.apple.mockRejectedValueOnce(new Error(`no answer for ${proof}`));
    store.apple.mockImplementationOnce(() => {
      throw new Error(`broken ${proof}`);
    });
    for (let index = 0; index < 2; index += 1) {
      const answer = await check(test, apple(proof));
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ verdict: "unverified" });
    }
    expect(await rows(test.game, "SELECT name, value FROM counters")).toEqual([
      { name: "receipts.unverified", value: 2 }
    ]);
    const warnings = test.app.log.trace().filter(entry => entry.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(test.app.log.trace())).not.toContain(proof);
    expect(JSON.stringify(await rows(test.game, "SELECT * FROM counters"))).not.toContain(proof);
  });

  // Catches a database that refuses (the account's daily limit) reaching the game as an error:
  // the check answers, and a purchase that could not be recorded is not "valid".
  it("receipts: a database that refuses answers unverified and the handler does not throw", async () => {
    const test = await bench();
    at(now);
    store.apple.mockResolvedValue({ verdict: "valid", purchase: "t-1", purchasedAt: bought });
    expect(await answerOf(test, apple())).toEqual({ verdict: "valid" });
    test.tally.fail = true;
    const answer = await check(test, apple());
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ verdict: "unverified" });
    test.tally.fail = false;
    expect(await rows(test.game, "SELECT seen FROM receipts")).toEqual([{ seen: 1 }]);
  });

  // Catches a Google check that asks the store without a service account, and one that does not
  // hand the secret, the token and the product over.
  it("receipts: google is asked with its service account and is unverified without one", async () => {
    const account = '{"client_email":"analytics@example.test"}';
    const test = await bench({ secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account } });
    at(now);
    store.google.mockResolvedValue({ verdict: "valid", purchase: "GPA.1", purchasedAt: bought });
    const answer = await check(test, { store: "google", product: "pack.small", proof: "token-1" });
    expect(answer.body).toEqual({ verdict: "valid" });
    expect(store.google).toHaveBeenCalledWith(
      "token-1",
      { apps, product: "pack.small" },
      account,
      expect.objectContaining({ deadline: expect.any(Number) })
    );
    expect(store.apple).not.toHaveBeenCalled();

    const bare = await bench();
    const refused = await check(bare, { store: "google", product: "pack.small", proof: "token-1" });
    expect(refused.body).toEqual({ verdict: "unverified" });
    expect(store.google).toHaveBeenCalledTimes(1);
  });

  // Catches an unconfigured game that accepts every proof (an empty list matched by nothing, or a
  // Google loop over no app answering `invalid`), a store asked without apps, and a warning written
  // on every request instead of once.
  it("receipts: a project with no apps answers unverified for both stores, calls no store and warns once", async () => {
    const account = '{"client_email":"analytics@example.test"}';
    const test = await bench({ apps: [], secrets: { ANALYTICS_GOOGLE_SERVICE_ACCOUNT: account } });
    at(now);
    store.apple.mockResolvedValue({ verdict: "valid", purchase: "t-1", purchasedAt: bought });
    store.google.mockResolvedValue({ verdict: "valid", purchase: "t-2", purchasedAt: bought });
    expect(await answerOf(test, apple())).toEqual({ verdict: "unverified" });
    expect(
      await answerOf(test, { store: "google", product: "pack.small", proof: "token-1" })
    ).toEqual({ verdict: "unverified" });
    expect(store.apple).not.toHaveBeenCalled();
    expect(store.google).not.toHaveBeenCalled();
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM receipts")).toEqual([{ n: 0 }]);
    const warnings = test.app.log.trace().filter(entry => entry.level === "warn");
    expect(warnings.map(entry => entry.event)).toEqual(["analytics:no-apps"]);
  });

  // Catches a check gated by the project's collection switch or by the packet budget: neither is
  // the player's switch, and a purchase must be checked while the game is paused or over budget
  // (delta spec G: nothing on the server reads a consent or analytics switch).
  it("receipts: the check does not read the collection switch or the packet budget", async () => {
    const test = await bench({ budget: 1 });
    at(now);
    const open = await send(test, packet("p-1"));
    const closed = await send(test, packet("p-2"));
    expect([open.status, closed.status]).toEqual([200, 429]);
    await test.shared
      .prepare("UPDATE projects SET control = ?")
      .bind(JSON.stringify({ collect: false, sample: 5, off: ["session"] }))
      .run();
    const fresh = test.newApp();
    store.apple.mockResolvedValue({ verdict: "valid", purchase: "t-1", purchasedAt: bought });
    const response = await fresh.analytics.receipts.check(test.env, receiptRequest(apple()));
    expect(await response.json()).toEqual({ verdict: "valid" });
  });

  // Catches a route that was not added to `gameEndpoints()`.
  it("receipts: POST /v1/receipt/{project} is a game endpoint with the CORS header", async () => {
    const test = await bench();
    at(now);
    store.apple.mockResolvedValue({ verdict: "valid", purchase: "t-1", purchasedAt: bought });
    const response = await test.app.server.handle(receiptRequest(apple()), test.env, test.exec);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ verdict: "valid" });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });
});

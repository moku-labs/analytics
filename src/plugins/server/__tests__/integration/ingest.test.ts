/* oxlint-disable unicorn/no-null -- `only: null` is the wire value of the answer under test */
import { describe, expect, it } from "vitest";
import {
  at,
  type Bench,
  bench,
  packet,
  playerA,
  playerB,
  playerC,
  record,
  rows,
  rowsOf,
  send
} from "./harness";

/** Day D-1 gets player A's packet, day D starts with player B's: D already has a packet. */
async function dayWithPacket(): Promise<Bench> {
  const test = await bench();
  at("2026-12-04T10:00:00Z");
  const before = await send(test, packet("p-a-1", playerA));
  expect(before.body.status).toBe("accepted");
  at("2026-12-05T09:00:00Z");
  const first = await send(test, packet("p-b-1", playerB));
  expect(first.body.status).toBe("accepted");
  at("2026-12-05T10:00:00Z");
  return test;
}

/** The country of the one packet sent, as stored in packets, players and player_days. */
async function storedCountries(test: Bench): Promise<string[]> {
  const stored = [
    ...(await rows(test.game, "SELECT country FROM packets")),
    ...(await rows(test.game, "SELECT country FROM players")),
    ...(await rows(test.game, "SELECT country FROM player_days"))
  ];
  return stored.map(row => (row as { country: string }).country);
}

// Every case but the last starts on a day that already has a packet (`dayWithPacket`).
describe("ingest rows", () => {
  it("a new player's first packet writes 4", async () => {
    const test = await dayWithPacket();
    const written = await rowsOf(test, () => send(test, packet("p-c-1", playerC)));
    expect(written).toBe(4);
  });

  it("a known player's first packet of the day writes 3", async () => {
    const test = await dayWithPacket();
    const written = await rowsOf(test, () => send(test, packet("p-a-2", playerA)));
    expect(written).toBe(3);
  });

  it("the second packet of the day writes 2", async () => {
    const test = await dayWithPacket();
    const written = await rowsOf(test, () => send(test, packet("p-b-2", playerB)));
    expect(written).toBe(2);
  });

  it("a repeat writes 0", async () => {
    const test = await dayWithPacket();
    let answer = { status: 0, body: {} as Record<string, unknown> };
    const written = await rowsOf(test, async () => {
      answer = await send(test, packet("p-b-1", playerB));
    });
    expect(written).toBe(0);
    expect(answer.status).toBe(200);
    expect(answer.body.status).toBe("duplicate");
  });

  it("yesterday's packet repeated today writes 0 and no player_days row", async () => {
    const test = await dayWithPacket();
    const written = await rowsOf(test, () => send(test, packet("p-a-1", playerA)));
    expect(written).toBe(0);
    const today = await rows(
      test.game,
      "SELECT * FROM player_days WHERE day = '2026-12-05' AND player = ?",
      playerA
    );
    expect(today).toEqual([]);
  });

  it("today's packet id with another player id and a crash flag writes 0", async () => {
    const test = await dayWithPacket();
    const forged = packet("p-b-1", playerC, {
      records: [record("session.end", { status: "crashed" })]
    });
    const written = await rowsOf(test, () => send(test, forged));
    expect(written).toBe(0);
    expect(await rows(test.game, "SELECT * FROM players WHERE player = ?", playerC)).toEqual([]);
    const flags = await rows(
      test.game,
      "SELECT crashed FROM player_days WHERE player = ?",
      playerB
    );
    expect(flags).toEqual([{ crashed: 0 }]);
  });

  it("the same packet id from another isolate in the same millisecond with another player writes 0", async () => {
    const test = await dayWithPacket();
    await send(test, packet("p-a-2", playerA));
    const other = test.newApp();
    const forged = packet("p-a-2", playerC, {
      records: [record("session.end", { status: "crashed" })]
    });
    const written = await rowsOf(test, () => send(test, forged, { app: other }));
    expect(written).toBe(0);
    expect(await rows(test.game, "SELECT * FROM players WHERE player = ?", playerC)).toEqual([]);
  });

  it("the first packet of a new month writes the last_month row once", async () => {
    const test = await bench();
    at("2026-11-30T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    at("2026-12-01T09:00:00Z");
    await send(test, packet("p-b-1", playerB));
    at("2026-12-01T10:00:00Z");
    const first = await rowsOf(test, () => send(test, packet("p-a-2", playerA)));
    const second = await rowsOf(test, () => send(test, packet("p-a-3", playerA)));
    expect([first, second]).toEqual([4, 2]);
    const player = await rows(
      test.game,
      "SELECT last_month FROM players WHERE player = ?",
      playerA
    );
    expect(player).toEqual([{ last_month: "2026-12" }]);
  });
});

describe("ingest", () => {
  it("install_week of a known player is the player's first week", async () => {
    const test = await bench();
    at("2026-11-23T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-2", playerA));
    await send(test, packet("p-b-1", playerB));
    const weeks = await rows(test.game, "SELECT packet, install_week FROM packets ORDER BY id");
    expect(weeks).toEqual([
      { packet: "p-a-1", install_week: "2026-W48" },
      { packet: "p-a-2", install_week: "2026-W48" },
      { packet: "p-b-1", install_week: "2026-W49" }
    ]);
  });

  it("country is the request's cf.country, not the phone's from.region, in packets, players and player_days", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const spain = packet("p-a-1", playerA);
    spain.from.region = "GB";
    await send(test, spain, { cf: { country: "ES" }, headers: { "cf-ipcountry": "DE" } });
    expect(await storedCountries(test)).toEqual(["ES", "ES", "ES"]);
    const [kept] = await rows<{ locale: string }>(test.game, "SELECT locale FROM packets");
    expect(kept?.locale).toBe("ru");
  });

  it.each([
    ["Cloudflare's unknown XX", { country: "XX" }],
    ["Tor T1", { country: "T1" }],
    ["lowercase letters", { country: "es" }],
    ["three letters", { country: "ESP" }],
    ["a number", { country: 42 }],
    ["a cf without country", { colo: "WAW" }],
    ["no cf at all", undefined]
  ])("country is empty for %s and never falls back to from.region", async (_name, cf) => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const answer = await send(test, packet("p-a-1", playerA), cf ? { cf } : {});
    expect(answer.body.status).toBe("accepted");
    expect(await storedCountries(test)).toEqual(["", "", ""]);
  });

  it("packets.steps holds the packet's steps and costs no extra row", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    const withSteps = packet("p-a-2", playerA, {
      records: [
        record("progress.start", { track: "main", step: "intro" }),
        record("progress.complete", { track: "main", step: "intro" }),
        record("progress.complete", { track: "main", step: "intro" })
      ]
    });
    const written = await rowsOf(test, () => send(test, withSteps));
    expect(written).toBe(2);
    const [stored] = await rows<{ steps: string }>(
      test.game,
      "SELECT steps FROM packets WHERE packet = 'p-a-2'"
    );
    expect(JSON.parse(stored?.steps ?? "[]")).toEqual([
      "main\u001Fintro:start",
      "main\u001Fintro:complete"
    ]);
    const [plain] = await rows(test.game, "SELECT steps FROM packets WHERE packet = 'p-a-1'");
    expect(plain).toEqual({ steps: "" });
  });

  it("refusals: 413, 404, 401, 429, 400 each with nothing written", async () => {
    let allowed = true;
    const test = await bench({ allow: () => allowed });
    at("2026-12-05T10:00:00Z");
    const cases: [number, () => Promise<{ status: number; body: Record<string, unknown> }>][] = [
      [413, () => send(test, `{"packet":"${"x".repeat(48_000)}"}`)],
      [404, () => send(test, packet("p-1"), { path: "/v1/ingest/nope" })],
      [401, () => send(test, packet("p-1"), { sig: "AAAA" })],
      [400, () => send(test, "not json")],
      [400, () => send(test, JSON.stringify({ packet: "p-1" }))],
      [
        429,
        async () => {
          allowed = false;
          return send(test, packet("p-1"));
        }
      ]
    ];
    for (const [code, call] of cases) {
      let answer = { status: 0, body: {} as Record<string, unknown> };
      const written = await rowsOf(test, async () => {
        answer = await call();
      });
      expect({ code: answer.status, written }).toEqual({ code, written: 0 });
    }
    expect(await rows(test.game, "SELECT id FROM packets")).toEqual([]);
  });

  it("refusals carry their code, the CORS header and, for 429, retry-after", async () => {
    const test = await bench({ allow: () => false });
    at("2026-12-05T10:00:00Z");
    const limited = await send(test, packet("p-1"));
    expect(limited.headers.get("access-control-allow-origin")).toBe("*");
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(limited.body).toEqual({
      control: { collect: true, sample: 1, only: null, off: [], quietHours: 0 }
    });
    const unknown = await send(test, packet("p-1"), { path: "/v1/ingest/nope" });
    expect(unknown.body).toEqual({ error: "unknown-project" });
  });

  it("a paused project answers 404", async () => {
    const test = await bench({ status: "paused" });
    at("2026-12-05T10:00:00Z");
    const answer = await send(test, packet("p-1"));
    expect(answer.status).toBe(404);
  });

  it("a D1 error answers counted with quietHours 1", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    test.tally.fail = true;
    const answer = await send(test, packet("p-a-2", playerA));
    test.tally.fail = false;
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ status: "counted", control: { quietHours: 1 } });
    const warnings = test.app.log.trace().filter(entry => entry.level === "warn");
    // The bench has no time key, so `analytics:no-time-key` is logged once besides.
    expect(warnings.filter(entry => entry.event === "analytics:ingest-counted")).toHaveLength(1);
    expect(JSON.stringify(warnings)).not.toContain("p-a-2");
    expect(JSON.stringify(warnings)).not.toContain(playerA);
    await send(test, packet("p-a-3", playerA));
    const counters = await rows(test.game, "SELECT day, name, value FROM counters");
    expect(counters).toEqual([{ day: "2026-12-05", name: "packets.counted", value: 1 }]);
  });

  it("an accepted answer carries the day, the control and the time", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const answer = await send(test, packet("p-a-1", playerA));
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
    expect(answer.body).toEqual({
      status: "accepted",
      day: "2026-12-05",
      control: { collect: true, sample: 1, only: null, off: [], quietHours: 0 }
    });
    expect(await rows(test.game, "SELECT day, first_id FROM days")).toEqual([
      { day: "2026-12-05", first_id: 1 }
    ]);
  });
});

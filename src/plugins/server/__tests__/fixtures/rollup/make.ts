// Writes the recorded fixtures of the rollup tests: small days of packet rows and player rows whose
// metric tables the tests count by hand. Deterministic: the same file comes out on every run.
// Run once after a change here: `bun src/plugins/server/__tests__/fixtures/rollup/make.ts`.
// The rows are written as ingest would store them (facts and steps as JSON text); they are not the
// output of any run of the server.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Fact = [metric: string, k1: string, k2: string, count: number, sum: number];
type Row = Record<string, string | number | null>;

// Player ids. Their chunk for two chunks is (unicode(c0) * 64 + unicode(c1)) % 2:
// A "Qm" 5293 -> 1, B "Zz" 5882 -> 0, C "Aa" 4257 -> 1. The same ids as the bench's players.
const A = "Qm3x0c1bq7yJfT2aV9dKzA";
const B = "Zz9y8x7w6v5u4t3s2r1q0A";
const C = "Aa1Bb2Cc3Dd4Ee5Ff6Gg7H";

/** One packet row with the columns ingest fills. */
type PacketSpec = {
  id: number;
  day: string;
  player: string;
  version: string;
  platform: string;
  country: string;
  week: string;
  sample: number;
  facts: Fact[];
  steps?: string[];
};

function packetRow(spec: PacketSpec): Row {
  const steps = spec.steps ?? [];
  return {
    id: spec.id,
    packet: `p-${spec.id}`,
    day: spec.day,
    received_at: Date.parse(`${spec.day}T12:00:00Z`) + spec.id,
    schema: "1-0-0",
    version: spec.version,
    build: 31,
    platform: spec.platform,
    os: "14",
    device: "SM-A266B",
    ram_gb: 4,
    locale: "ru",
    country: spec.country,
    player: spec.player,
    install_week: spec.week,
    sample: spec.sample,
    session: `s-${spec.id}`,
    records: spec.facts.length,
    dropped: 0,
    facts: JSON.stringify(spec.facts),
    // oxlint-disable-next-line unicorn/no-null -- `packets.errors` is SQL NULL in a packet with no errors
    errors: null,
    steps: steps.length > 0 ? JSON.stringify(steps.map(step => `main\u001F${step}`)) : "",
    body: "{}"
  };
}

function playerRow(player: string, firstDay: string, week: string, platform = "android"): Row {
  return {
    player,
    first_day: firstDay,
    first_week: week,
    version: "1.0.3",
    platform,
    country: "UA",
    last_month: "2026-12"
  };
}

function dayRow(player: string, day: string, extra: Partial<Row> = {}): Row {
  return {
    day,
    player,
    version: "1.0.3",
    platform: "android",
    country: "UA",
    sample: 1,
    crashed: 0,
    paid: 0,
    ...extra
  };
}

// The day fixture: 2026-12-04 (the day that ended at 03:23 on 2026-12-05) and two packets of
// 2026-12-05. Player A plays 1.0.2 and 1.0.3; B is sampled 1 in 2.
const day = {
  days: [
    { day: "2026-12-04", first_id: 1 },
    { day: "2026-12-05", first_id: 6 }
  ],
  packets: [
    packetRow({
      id: 1,
      day: "2026-12-04",
      player: A,
      version: "1.0.2",
      platform: "android",
      country: "UA",
      week: "2026-W49",
      sample: 1,
      facts: [
        ["sessions.count", "", "", 1, 2000],
        ["economy.spend", "gold", "shop", 2, 30],
        ["dist.load", "23", "", 1, 0]
      ]
    }),
    packetRow({
      id: 2,
      day: "2026-12-04",
      player: A,
      version: "1.0.3",
      platform: "android",
      country: "UA",
      week: "2026-W49",
      sample: 1,
      facts: [
        ["sessions.count", "", "", 1, 1000],
        ["economy.spend", "gold", "shop", 1, 10],
        ["dist.load", "21", "", 1, 0]
      ]
    }),
    packetRow({
      id: 3,
      day: "2026-12-04",
      player: B,
      version: "1.0.3",
      platform: "android",
      country: "PL",
      week: "2026-W48",
      sample: 2,
      facts: [
        ["sessions.count", "", "", 1, 3000],
        ["economy.spend", "gold", "bank", 1, 5],
        ["dist.load", "23", "", 1, 0]
      ]
    }),
    packetRow({
      id: 4,
      day: "2026-12-04",
      player: C,
      version: "1.0.3",
      platform: "ios",
      country: "",
      week: "2026-W49",
      sample: 1,
      facts: [
        ["sessions.count", "", "", 1, 500],
        ["packets.schema", "1-0-0", "", 1, 0],
        ["dist.balance", "gems", "4", 1, 0]
      ]
    }),
    packetRow({
      id: 5,
      day: "2026-12-04",
      player: B,
      version: "1.0.3",
      platform: "android",
      country: "PL",
      week: "2026-W48",
      sample: 2,
      facts: [["economy.spend", "gold", "shop", 1, 4]]
    }),
    packetRow({
      id: 6,
      day: "2026-12-05",
      player: A,
      version: "1.0.3",
      platform: "android",
      country: "UA",
      week: "2026-W49",
      sample: 1,
      facts: [["sessions.count", "", "", 1, 1500]]
    }),
    packetRow({
      id: 7,
      day: "2026-12-05",
      player: C,
      version: "1.0.3",
      platform: "ios",
      country: "",
      week: "2026-W49",
      sample: 1,
      facts: [
        ["sessions.count", "", "", 1, 700],
        ["dist.load", "19", "", 1, 0]
      ]
    })
  ],
  players: [
    { ...playerRow(A, "2026-12-04", "2026-W49"), version: "1.0.2" },
    { ...playerRow(B, "2026-11-27", "2026-W48"), country: "PL" },
    { ...playerRow(C, "2026-12-04", "2026-W49", "ios"), country: "" }
  ],
  player_days: [
    dayRow(A, "2026-12-04", { version: "1.0.2", paid: 1 }),
    dayRow(B, "2026-12-04", { country: "PL", sample: 2, crashed: 1 }),
    dayRow(C, "2026-12-04", { platform: "ios", country: "" }),
    dayRow(A, "2026-12-05"),
    dayRow(C, "2026-12-05", { platform: "ios", country: "" })
  ]
};

// The players fixture: 31 days of player rows ending on 2026-12-04, no packets. Ids are padded
// names; these tables do not check the id's form.
const id = (name: string) => name.padEnd(22, "x");
const players = {
  days: [{ day: "2026-12-04", first_id: 1 }],
  packets: [],
  players: [
    playerRow(id("r1"), "2026-12-03", "2026-W49"),
    playerRow(id("r3a"), "2026-12-01", "2026-W49"),
    playerRow(id("r3b"), "2026-12-01", "2026-W49", "ios"),
    playerRow(id("r7"), "2026-11-27", "2026-W48"),
    playerRow(id("r14"), "2026-11-20", "2026-W47"),
    playerRow(id("r30"), "2026-11-04", "2026-W45", "web"),
    playerRow(id("r5"), "2026-11-29", "2026-W48"),
    playerRow(id("old"), "2026-11-03", "2026-W45"),
    playerRow(id("w1"), "2026-11-28", "2026-W48"),
    playerRow(id("w2"), "2026-11-27", "2026-W48"),
    playerRow(id("m1"), "2026-11-05", "2026-W45", "ios"),
    playerRow(id("x"), "2026-11-04", "2026-W45")
  ],
  player_days: [
    dayRow(id("r1"), "2026-12-04"),
    dayRow(id("r1"), "2026-12-03"),
    dayRow(id("r3a"), "2026-12-04"),
    dayRow(id("r3b"), "2026-12-04", { platform: "ios", sample: 2 }),
    dayRow(id("r7"), "2026-12-04"),
    dayRow(id("r14"), "2026-12-04", { version: "1.0.2" }),
    dayRow(id("r30"), "2026-12-04", { platform: "web" }),
    dayRow(id("r5"), "2026-12-04"),
    dayRow(id("old"), "2026-12-04"),
    dayRow(id("w1"), "2026-11-28"),
    dayRow(id("w2"), "2026-11-27"),
    dayRow(id("m1"), "2026-11-05", { platform: "ios", sample: 2 }),
    dayRow(id("m1"), "2026-11-06", { platform: "ios" }),
    dayRow(id("x"), "2026-11-04")
  ]
};

// The funnel fixture: installs of weeks 2026-W49 and 2026-W50 and their steps, the night of
// 2026-12-13 (a Sunday). A is on intro:start in two packets.
const steps = (packetId: number, date: string, player: string, week: string, list: string[]): Row =>
  packetRow({
    id: packetId,
    day: date,
    player,
    version: "1.0.3",
    platform: "android",
    country: "UA",
    week,
    sample: 1,
    facts: [],
    steps: list
  });
const funnelPackets = [
  steps(1, "2026-12-01", A, "2026-W49", ["intro:start"]),
  steps(2, "2026-12-02", A, "2026-W49", ["intro:start", "intro:complete"]),
  steps(3, "2026-12-03", B, "2026-W49", ["intro:start"]),
  steps(4, "2026-12-08", C, "2026-W50", ["intro:start", "board:start"]),
  steps(5, "2026-12-09", A, "2026-W49", ["board:start"]),
  steps(6, "2026-12-10", B, "2026-W49", []),
  steps(7, "2026-12-13", B, "2026-W49", [])
];
const funnel = {
  days: funnelPackets.map(row => ({ day: row.day, first_id: row.id })),
  packets: funnelPackets,
  players: [],
  player_days: []
};

const here = path.dirname(fileURLToPath(import.meta.url));
for (const [name, fixture] of Object.entries({ day, players, funnel })) {
  writeFileSync(path.join(here, `${name}.json`), `${JSON.stringify(fixture, undefined, 2)}\n`);
}

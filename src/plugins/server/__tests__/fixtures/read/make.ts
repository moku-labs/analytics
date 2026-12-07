// Writes the recorded fixture of the read tests, `read.json`: three days of packet rows as ingest
// stores them (facts and steps from the protocol's `factsOf` over real records), the player rows,
// counters and quarantine rows. The read tests fill the metric tables from it by running the real
// hourly and nightly runs, and count every expected value by hand from the table below.
// Deterministic. Run once after a change here: `bun src/plugins/server/__tests__/fixtures/read/make.ts`.
//
// Players (22 characters; the second character's code is even for chunk 0 of 2):
//   P1 Ab, P2 Bb, P3 Cb, P4 Db, P5 Eb (chunk 0); P6 Fa, P7 Ga, P8 Ha (chunk 1); P9 Pw, P10 Pm.
//
// id day        player ver   plat    ctry device   ram  first ms  end        len  screen fps slow tex  other
//  1 2026-12-03 P1     1.0.3 android UA   SM-A266B 4    1000      -          -    -      -   -    -    spend gold/shop 10
//  2 2026-12-03 P2     1.0.3 android UA   SM-A266B 4    2000      -          -    -      -   -    -    spend gold/shop 10
//  3 2026-12-04 P1     1.0.3 android UA   SM-A266B 4    1000      exited     60   board  60  0.1  200  spend shop 10, bank 5; doneOffer; intro start+complete
//  4 2026-12-04 P2     1.0.3 android UA   SM-A266B 4    2000      exited     120  board  50  0.2  300  spend shop 10, bank 5; doneOffer; intro start+complete
//  5 2026-12-04 P3     1.0.3 android UA   SM-A266B 6    3000      crashed    180  shop   40  0.3  400  spend shop 10; doneOffer; intro start+complete
//  6 2026-12-04 P4     1.0.2 android PL   SM-A266B 4    4000      exited     240  board  30  0.4  500  spend shop 10; doneOffer; intro start; dropped 7
//  7 2026-12-04 P5     1.0.2 android PL   SM-A266B 6    5000      abnormal   300  board  20  0.5  600  spend shop 10; doneOffer; intro start
//  8 2026-12-04 P6     1.0.3 ios     UA   iPhone14 6    1500      exited     90   board  60  0    100  spend shop 10; doneOffer; intro start
//  9 2026-12-04 P7     1.0.3 ios     UA   iPhone14 6    2500      exited     150  shop   60  0    100  spend shop 10
// 10 2026-12-04 P8     1.0.2 ios     UA   iPhone14 6    3500      ok         210  board  60  0    100  spend shop 10
// 11 2026-12-04 P1     1.0.3 android UA   SM-A266B 4    (none)    -          -    -      -   -    -    clock "device"
// 12 2026-12-05 P1     1.0.3 android UA   SM-A266B 4    1000      -          -    -      -   -    -    spend gold/shop 10
// 13 2026-12-05 P2     1.0.3 android UA   SM-A266B 4    2000      -          -    -      -   -    -    -
// The fps column is the `fps` of the packet's `perf.summary` (`sessions.fps` is fed by it). Install
// week of every packet 2026-W49. Player days: P1, P2 on 12-03;
// P1 to P8 on 12-04 (P3, P5 crashed; P1 to P6 paid); P1, P2 on 12-05; P9 android on 11-30; P10
// android on 11-10. Counters: 12-04 packets.duplicate 3, packets.quarantined 4, receipts.valid 2,
// receipts.unverified 1; 12-05 packets.counted 1. Quarantine rows on 12-04: unknown-name twice,
// wrong-type once.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Packet, PacketRecord } from "../../../../../protocol";
import { defineSchema, factsOf } from "../../../../../protocol";

type Row = Record<string, string | number | null>;

const id = (name: string) => name.padEnd(22, "x");
const [P1, P2, P3, P4, P5, P6, P7, P8, P9, P10] = [
  "Ab",
  "Bb",
  "Cb",
  "Db",
  "Eb",
  "Fa",
  "Ga",
  "Ha",
  "Pw",
  "Pm"
].map(name => id(name)) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string
];

const schema = defineSchema({
  version: "1-0-0",
  game: "memory-missing",
  progress: { main: { steps: ["intro", "board"] } },
  offers: ["starter"],
  products: ["pack.small"]
});

const record = (name: string, a: PacketRecord["a"], t = 10): PacketRecord => ({
  name,
  t,
  sev: "info",
  by: "app",
  a
});

type Spec = {
  id: number;
  day: string;
  player: string;
  version: string;
  platform: "android" | "ios";
  country: string;
  device: string;
  ram: number;
  records: PacketRecord[];
  dropped?: number;
};

type End = {
  status: string;
  t: number;
  screen: string;
  fps: number;
  slow: number;
  texture: number;
};

const start = (ms: number | undefined, clock = "server") =>
  record("session.start", ms === undefined ? { clock } : { firstScreenMs: ms, clock }, 0);
const ending = (end: End) => [
  record("perf.summary", { fps: end.fps, slowShare: end.slow, textureMb: end.texture }, end.t),
  record("session.end", { status: end.status, screen: end.screen }, end.t)
];
const spend = (where: string, sum: number) =>
  record("economy.spend", { currency: "gold", where, sum });
const bought = record("purchase.done", { product: "pack.small", offer: "starter" });
const step = (event: "start" | "complete") =>
  record(`progress.${event}`, { track: "main", step: "intro" });

const android = { platform: "android" as const, country: "UA", device: "SM-A266B" };
const iphone = { platform: "ios" as const, country: "UA", device: "iPhone14", ram: 6 };

const specs: Spec[] = [
  {
    id: 1,
    day: "2026-12-03",
    player: P1,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [start(1000), spend("shop", 10)]
  },
  {
    id: 2,
    day: "2026-12-03",
    player: P2,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [start(2000), spend("shop", 10)]
  },
  {
    id: 3,
    day: "2026-12-04",
    player: P1,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [
      start(1000),
      spend("shop", 10),
      spend("bank", 5),
      bought,
      step("start"),
      step("complete"),
      ...ending({ status: "exited", t: 60, screen: "board", fps: 60, slow: 0.1, texture: 200 })
    ]
  },
  {
    id: 4,
    day: "2026-12-04",
    player: P2,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [
      start(2000),
      spend("shop", 10),
      spend("bank", 5),
      bought,
      step("start"),
      step("complete"),
      ...ending({ status: "exited", t: 120, screen: "board", fps: 50, slow: 0.2, texture: 300 })
    ]
  },
  {
    id: 5,
    day: "2026-12-04",
    player: P3,
    version: "1.0.3",
    ...android,
    ram: 6,
    records: [
      start(3000),
      spend("shop", 10),
      bought,
      step("start"),
      step("complete"),
      ...ending({ status: "crashed", t: 180, screen: "shop", fps: 40, slow: 0.3, texture: 400 })
    ]
  },
  {
    id: 6,
    day: "2026-12-04",
    player: P4,
    version: "1.0.2",
    ...android,
    country: "PL",
    ram: 4,
    dropped: 7,
    records: [
      start(4000),
      spend("shop", 10),
      bought,
      step("start"),
      ...ending({ status: "exited", t: 240, screen: "board", fps: 30, slow: 0.4, texture: 500 })
    ]
  },
  {
    id: 7,
    day: "2026-12-04",
    player: P5,
    version: "1.0.2",
    ...android,
    country: "PL",
    ram: 6,
    records: [
      start(5000),
      spend("shop", 10),
      bought,
      step("start"),
      ...ending({ status: "abnormal", t: 300, screen: "board", fps: 20, slow: 0.5, texture: 600 })
    ]
  },
  {
    id: 8,
    day: "2026-12-04",
    player: P6,
    version: "1.0.3",
    ...iphone,
    records: [
      start(1500),
      spend("shop", 10),
      bought,
      step("start"),
      ...ending({ status: "exited", t: 90, screen: "board", fps: 60, slow: 0, texture: 100 })
    ]
  },
  {
    id: 9,
    day: "2026-12-04",
    player: P7,
    version: "1.0.3",
    ...iphone,
    records: [
      start(2500),
      spend("shop", 10),
      ...ending({ status: "exited", t: 150, screen: "shop", fps: 60, slow: 0, texture: 100 })
    ]
  },
  {
    id: 10,
    day: "2026-12-04",
    player: P8,
    version: "1.0.2",
    ...iphone,
    records: [
      start(3500),
      spend("shop", 10),
      ...ending({ status: "ok", t: 210, screen: "board", fps: 60, slow: 0, texture: 100 })
    ]
  },
  {
    id: 11,
    day: "2026-12-04",
    player: P1,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [start(undefined, "device")]
  },
  {
    id: 12,
    day: "2026-12-05",
    player: P1,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [start(1000), spend("shop", 10)]
  },
  {
    id: 13,
    day: "2026-12-05",
    player: P2,
    version: "1.0.3",
    ...android,
    ram: 4,
    records: [start(2000)]
  }
];

function packetRow(spec: Spec): Row {
  const packet: Packet = {
    packet: `p-${spec.id}`,
    schema: "1-0-0",
    sentAfter: 12.5,
    from: {
      game: "memory-missing",
      version: spec.version,
      build: 31,
      platform: spec.platform,
      os: "14",
      device: spec.device,
      ramGb: spec.ram,
      locale: "ru",
      region: spec.country
    },
    player: { id: spec.player },
    session: { id: `s-${spec.id}`, sample: 1 },
    records: spec.records,
    dropped: spec.dropped ?? 0
  };
  const { facts, steps } = factsOf(packet, schema);
  return {
    id: spec.id,
    packet: packet.packet,
    day: spec.day,
    received_at: Date.parse(`${spec.day}T12:00:00Z`) + spec.id,
    schema: "1-0-0",
    version: spec.version,
    build: 31,
    platform: spec.platform,
    os: "14",
    device: spec.device,
    ram_gb: spec.ram,
    locale: "ru",
    country: spec.country,
    player: spec.player,
    install_week: "2026-W49",
    sample: 1,
    session: packet.session.id,
    records: spec.records.length,
    dropped: packet.dropped,
    facts: JSON.stringify(facts),
    // oxlint-disable-next-line unicorn/no-null -- `packets.errors` is SQL NULL in a packet with no errors
    errors: null,
    steps,
    // As ingest stores it (`storeColumn`): the clean packet's JSON, read back through `store`.
    body: JSON.stringify(packet)
  };
}

function playerRow(player: string, firstDay: string, version = "1.0.3", platform = "android"): Row {
  return {
    player,
    first_day: firstDay,
    first_week: "2026-W49",
    version,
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

const fixture = {
  days: [
    { day: "2026-12-03", first_id: 1 },
    { day: "2026-12-04", first_id: 3 },
    { day: "2026-12-05", first_id: 12 }
  ],
  packets: specs.map(spec => packetRow(spec)),
  players: [
    playerRow(P1, "2026-12-03"),
    playerRow(P2, "2026-12-03"),
    playerRow(P3, "2026-12-04"),
    playerRow(P4, "2026-12-04", "1.0.2"),
    playerRow(P5, "2026-12-04", "1.0.2"),
    playerRow(P6, "2026-12-04", "1.0.3", "ios"),
    playerRow(P7, "2026-12-04", "1.0.3", "ios"),
    playerRow(P8, "2026-12-04", "1.0.2", "ios"),
    { ...playerRow(P9, "2026-11-30"), first_week: "2026-W49" },
    { ...playerRow(P10, "2026-11-10"), first_week: "2026-W46" }
  ],
  player_days: [
    dayRow(P1, "2026-12-03"),
    dayRow(P2, "2026-12-03"),
    dayRow(P1, "2026-12-04", { paid: 1 }),
    dayRow(P2, "2026-12-04", { paid: 1 }),
    dayRow(P3, "2026-12-04", { paid: 1, crashed: 1 }),
    dayRow(P4, "2026-12-04", { version: "1.0.2", country: "PL", paid: 1 }),
    dayRow(P5, "2026-12-04", { version: "1.0.2", country: "PL", paid: 1, crashed: 1 }),
    dayRow(P6, "2026-12-04", { platform: "ios", paid: 1 }),
    dayRow(P7, "2026-12-04", { platform: "ios" }),
    dayRow(P8, "2026-12-04", { version: "1.0.2", platform: "ios" }),
    dayRow(P1, "2026-12-05"),
    dayRow(P2, "2026-12-05"),
    dayRow(P9, "2026-11-30"),
    dayRow(P10, "2026-11-10")
  ],
  counters: [
    { day: "2026-12-04", name: "packets.duplicate", value: 3 },
    { day: "2026-12-04", name: "packets.quarantined", value: 4 },
    { day: "2026-12-04", name: "receipts.valid", value: 2 },
    { day: "2026-12-04", name: "receipts.unverified", value: 1 },
    { day: "2026-12-05", name: "packets.counted", value: 1 }
  ],
  quarantine: ["unknown-name", "unknown-name", "wrong-type"].map((reason, index) => {
    // The wrong-type row holds P1's id, as a quarantined packet of P1 would: `players.delete`
    // removes it on its last call.
    const body =
      reason === "wrong-type" ? JSON.stringify({ player: { id: P1 }, records: [] }) : "{}";
    return {
      day: "2026-12-04",
      received_at: Date.parse("2026-12-04T13:00:00Z") + index,
      reason,
      detail: "shop.open",
      schema: "1-0-0",
      version: "1.0.3",
      build: 31,
      platform: "android",
      size: body.length,
      body
    };
  })
};

const here = path.dirname(fileURLToPath(import.meta.url));
writeFileSync(path.join(here, "read.json"), `${JSON.stringify(fixture, undefined, 2)}\n`);

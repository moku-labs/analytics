import { describe, expect, it } from "vitest";
import { sign } from "../../../../protocol";
import { utf8Length } from "../../../../protocol/context";
import { day, drain, type Fake, fakeSeams, noon, setup, started } from "../fixtures/scope";

const offerShown = { name: "offer.shown", fields: { offer: "starter", where: "other" } };

/**
 * The ingest URL of a body signed with the project key of the fixture.
 *
 * @param body - The posted text.
 * @returns The URL the signature over that text gives.
 */
const signedUrl = (body: string) => `https://analytics.test/v1/ingest/mm?sig=${sign("k3y", body)}`;

/**
 * One start of the app over the same storage: the stored state is read and the first rest came.
 *
 * @param fake - The seams, shared across starts.
 * @returns The parts of this start.
 */
const restart = async (fake: Fake) => {
  const parts = setup(fake);
  parts.state.core.started = true;
  parts.kit.transport.load();
  parts.kit.transport.rest();
  await drain();
  return parts;
};

/** The stored queue, as JSON. */
type StoredEntry = { day: string; body: string; at?: unknown };

describe("transport: held", () => {
  // Bug: a packet that waited in the queue is sent as it was packed, so the server cannot work out
  // when its records happened; or `held` is not signed, so the server refuses the packet; or `held`
  // is written into the queue, so a retry sends the wait of the first try.
  it("a packet packed at 1000 s and sent at 8200 s after a restart carries held: 7200", async () => {
    const fake = fakeSeams();
    fake.clock.now = 1_000_000;
    const packing = started(fake);
    packing.kit.records.track(offerShown);
    packing.kit.transport.pack();
    const [stored] = JSON.parse(fake.stored.get("queue") ?? "[]") as StoredEntry[];
    expect(stored?.at).toBe(1_000_000);

    fake.clock.now = 8_200_000;
    fake.reply = () => ({ status: 503, text: "" });
    const sending = await restart(fake);

    const [request] = fake.requests;
    const { held, ...rest } = JSON.parse(request?.body ?? "{}") as { held?: number };
    expect(held).toBe(7200);
    expect(request?.url).toBe(signedUrl(request?.body ?? ""));
    expect(JSON.stringify(rest)).toBe(stored?.body);
    expect(sending.state.transport.queue[0]?.body).toBe(stored?.body);
    expect(JSON.parse(fake.stored.get("queue") ?? "[]")[0].body).toBe(stored?.body);
  });

  // Bug: a wait is made up for an entry an older install stored, for a device clock that went
  // back, for a stored time that is no time, or for a body that is no packet; or a body near the
  // cap is pushed over `packetBytes` by `held`, and the server refuses it as too big.
  it("an entry without at, with a later or a damaged at, not JSON, or at the cap goes unchanged", async () => {
    const fake = fakeSeams();
    const today = "2026-12-05";
    const shell = JSON.stringify({ packet: "p-4", pad: "" });
    const full = JSON.stringify({ packet: "p-4", pad: "x".repeat(48_000 - 5 - shell.length) });
    const entries: StoredEntry[] = [
      { day: today, body: JSON.stringify({ packet: "p-0" }) },
      { day: today, body: JSON.stringify({ packet: "p-1" }), at: noon + 5000 },
      { day: today, body: JSON.stringify({ packet: "p-2" }), at: -1 },
      { day: today, body: JSON.stringify({ packet: "p-3" }), at: "x" },
      { day: today, body: "not json", at: noon - 5000 },
      { day: today, body: full, at: noon - 1000 }
    ];
    fake.stored.set("queue", JSON.stringify(entries));

    await restart(fake);

    expect(fake.requests.map(request => request.body)).toEqual(entries.map(entry => entry.body));
    for (const request of fake.requests) expect(request.url).toBe(signedUrl(request.body));
  });

  // Bug: the packet is fitted to the whole `packetBytes`, so a packet filled to the cap has no
  // room for `held` and goes without it.
  it("a packet filled to the cap still fits packetBytes after held is added", () => {
    const packetBytes = 6000;
    const fill = (stack: string) => {
      const parts = started(fakeSeams(), { transport: { dev: "send", packetBytes } });
      parts.state.records.buffer.push({
        name: "error.flow",
        t: 1,
        sev: "error",
        by: "flow",
        a: { type: "Error", stack }
      });
      parts.kit.transport.pack();
      return parts;
    };
    const probe = fill("").state.transport.queue[0]?.body ?? "";

    // A stack that brings the packet to 5 bytes under the cap.
    const parts = fill("s".repeat(packetBytes - 5 - probe.length));
    parts.fake.clock.now += 3 * day + 123;
    parts.kit.transport.rest();

    const body = parts.fake.requests[0]?.body ?? "";
    expect(JSON.parse(body).held).toBe(259_200.123);
    expect(utf8Length(body)).toBeLessThanOrEqual(packetBytes);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { sign } from "../../../../protocol";
import { createKit } from "../../kit";
import type { ReceiptInput } from "../../types";
import { drain, fakeSeams, hosted, noon, type Reply } from "../fixtures/scope";

const input: ReceiptInput = {
  store: "apple",
  product: "crystals.small",
  purchase: "2000000123",
  proof: "PROOF-SECRET-7731"
};

/** What the server says: a `200` with a verdict. */
const verdictReply = (verdict: string): Reply => ({
  status: 200,
  text: JSON.stringify({ verdict })
});

/**
 * A collector after the first `flow:rest` whose server answers every request with `reply`.
 *
 * @param reply - The reply.
 * @returns The parts of the collector and its fake.
 */
function ready(reply: Reply) {
  const fake = fakeSeams();
  fake.reply = () => reply;
  const parts = hosted(fake);
  parts.kit.transport.rest();
  return { ...parts, fake };
}

/**
 * The events of `analytics:receipt` a host saw.
 *
 * @param emitted - Everything the host emitted.
 * @returns Their payloads.
 */
const receiptsOf = (emitted: { name: string; payload: unknown }[]) =>
  emitted.filter(event => event.name === "analytics:receipt").map(event => event.payload);

afterEach(() => {
  vi.useRealTimers();
});

describe("receipts", () => {
  // Bug: a stalled store check never answers, so the shop waits for a verdict forever.
  it("receipts.check ends in exactly one analytics:receipt, unverified on a timeout", async () => {
    vi.useFakeTimers();
    const { kit, emitted } = ready("stall");

    kit.receipts.check(input);
    await vi.advanceTimersByTimeAsync(4999);
    expect(receiptsOf(emitted)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "unverified" }]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(receiptsOf(emitted)).toHaveLength(1);
  });

  // Bug: a verdict of the server is mapped to another one, or the purchase id of the call is lost.
  it.each([
    "valid",
    "duplicate",
    "invalid",
    "unverified"
  ])("receipts: the verdict %s of the server comes back once with the purchase id", async verdict => {
    const { kit, emitted } = ready(verdictReply(verdict));

    kit.receipts.check(input);
    await drain();

    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict }]);
  });

  // Bug: a refusal, a broken answer or a dead network leaves the shop without an event, or with two.
  it.each([
    { status: 400, text: "{}" },
    { status: 401, text: "{}" },
    { status: 404, text: "{}" },
    { status: 413, text: "{}" },
    { status: 429, text: "{}" },
    { status: 500, text: "" },
    { status: 503, text: JSON.stringify({ error: "unavailable" }) },
    { status: 200, text: "not json" },
    { status: 200, text: JSON.stringify({ verdict: "ok" }) },
    { status: 200, text: JSON.stringify({}) },
    "reject"
  ] satisfies Reply[])("receipts: anything but a verdict of the server is unverified, once (%j)", async reply => {
    const { kit, emitted } = ready(reply);

    kit.receipts.check(input);
    await drain();

    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "unverified" }]);
  });

  // Bug: the request has the wrong shape or the wrong signature, or the proof leaks beyond the request.
  it("receipts: the request is the signed body of contract 02 and the proof is not kept", async () => {
    const { kit, fake, log, state } = ready(verdictReply("valid"));

    kit.receipts.check(input);
    await drain();

    const [request] = fake.requests;
    expect(fake.requests).toHaveLength(1);
    expect(request?.method).toBe("POST");
    expect(JSON.parse(request?.body ?? "")).toEqual({
      store: "apple",
      product: "crystals.small",
      proof: "PROOF-SECRET-7731"
    });
    expect(request?.url).toBe(
      `https://analytics.test/v1/receipt/mm?sig=${sign("k3y", request?.body ?? "")}`
    );
    const everything = JSON.stringify([
      [...fake.stored.values()],
      state.transport.queue,
      state.records.buffer,
      Object.values(log).map(spy => (spy as { mock?: { calls: unknown } }).mock?.calls)
    ]);
    expect(everything).not.toContain("PROOF-SECRET-7731");
  });

  // Bug: a player who switched the analytics off cannot have a purchase checked.
  it("receipts: a check is sent with consent off", async () => {
    const { kit, fake, state, emitted } = ready(verdictReply("valid"));
    state.core.consent = false;
    state.core.on = false;
    state.transport.control = { ...state.transport.control, collect: false };

    kit.receipts.check(input);
    await drain();

    expect(fake.requests).toHaveLength(1);
    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "valid" }]);
  });

  // Bug: a check made on the loading screen touches the network before the first rest.
  it("receipts: before the first rest the answer is unverified and nothing is sent", async () => {
    const fake = fakeSeams();
    const { kit, emitted } = hosted(fake);

    kit.receipts.check(input);
    await drain();

    expect(fake.requests).toHaveLength(0);
    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "unverified" }]);
  });

  // Bug: with no project or a blown fuse the call is silent, so a shop waits for an event.
  it("receipts: with no project and with a blown fuse the answer is unverified and nothing is sent", async () => {
    const off = ready(verdictReply("valid"));
    off.state.core.started = false;
    off.kit.receipts.check(input);

    const blown = ready(verdictReply("valid"));
    blown.state.guard.failures = 3;
    blown.kit.receipts.check(input);
    await drain();

    for (const parts of [off, blown]) {
      expect(parts.fake.requests).toHaveLength(0);
      expect(receiptsOf(parts.emitted)).toEqual([
        { purchase: "2000000123", verdict: "unverified" }
      ]);
    }
  });

  // Bug: the fuse blows while the request is out and its event is lost with the guarded callback.
  it("receipts: a fuse that blows while the request is out still gives one event", async () => {
    vi.useFakeTimers();
    const { kit, state, emitted } = ready("stall");

    kit.receipts.check(input);
    state.guard.failures = 3;
    await vi.advanceTimersByTimeAsync(5000);

    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "unverified" }]);
  });

  // Bug: a quiet period of the server is broken by a receipt call.
  it("receipts: during the quiet hours nothing is sent; after them it is", async () => {
    const { kit, fake, state, emitted } = ready(verdictReply("valid"));
    state.transport.network.quietUntil = noon + 3_600_000;

    kit.receipts.check(input);
    await drain();
    expect(fake.requests).toHaveLength(0);
    expect(receiptsOf(emitted)).toEqual([{ purchase: "2000000123", verdict: "unverified" }]);

    fake.clock.now = noon + 3_600_000;
    kit.receipts.check({ ...input, purchase: "2000000124" });
    await drain();
    expect(fake.requests).toHaveLength(1);
    expect(receiptsOf(emitted).at(-1)).toEqual({ purchase: "2000000124", verdict: "valid" });
  });

  // Bug: two checks at once share one answer, or the second waits for the first.
  it("receipts: two checks on the way each give their own event", async () => {
    const fake = fakeSeams();
    fake.reply = request =>
      verdictReply(
        (JSON.parse(request.body) as { product: string }).product === "a" ? "valid" : "invalid"
      );
    const { kit, emitted } = hosted(fake);
    kit.transport.rest();

    kit.receipts.check({ ...input, product: "a", purchase: "1" });
    kit.receipts.check({ ...input, product: "b", purchase: "2" });
    await drain();

    expect(fake.requests).toHaveLength(2);
    expect(receiptsOf(emitted)).toEqual([
      { purchase: "1", verdict: "valid" },
      { purchase: "2", verdict: "invalid" }
    ]);
  });

  // Bug: a bad input or a listener that throws takes the game down through the call.
  it("receipts: a garbage input and a throwing listener never throw out of check", async () => {
    const garbage = ready(verdictReply("valid"));
    expect(() => {
      garbage.kit.receipts.check(undefined as unknown as ReceiptInput);
    }).not.toThrow();
    await drain();
    expect(receiptsOf(garbage.emitted)).toEqual([{ purchase: "", verdict: "unverified" }]);

    const loud = ready(verdictReply("valid"));
    const throwing = createKit({
      ...loud.scope,
      host: {
        emit: () => {
          throw new Error("a listener of the game failed");
        }
      } as unknown as NonNullable<typeof loud.scope.host>
    });
    expect(() => {
      throwing.receipts.check(input);
    }).not.toThrow();
    await drain();
    expect(loud.state.guard.failures).toBe(0);
  });
});

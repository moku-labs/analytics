/**
 * @file game plugin — `transport`: packs the buffer into a packet of contract 01, keeps the queue,
 * and sends one request at a time after the first `flow:rest`, at most `packetsPerDay` a day. In
 * `dev` mode a packet is one `ctx.log.info` line and is not sent. The server's word (`control`, a
 * quiet period, the pause after failed sends) is kept under `control`, the day count under `last`.
 */
import type { Packet, PacketFrom, Platform } from "../../../protocol";
import { sign } from "../../../protocol";
import { utf8Length } from "../../../protocol/context";
import { dayMs, dayOf, hourMs, secondMs } from "../calendar";
import type { ClockApi, GuardApi, RecordsApi, TransportApi } from "../modules";
import { doubledPause, isPause } from "../pause";
import { drop, setOn } from "../state";
import { isCount, isObject, readKey, writeKey } from "../store";
import type { QueuedPacket, Scope, SessionState } from "../types";
import { ingestUrl, maxTextChars, post } from "../wire";
import { createForgetSender } from "./forget";
import { fitPacket } from "./pack";
import { readQueue, trimQueue, writeQueue } from "./queue";
import { isControl, outcomeOf, quietHoursOf, readAnswer, type SendOutcome } from "./send";

/** The platforms of contract 01. */
const platforms: ReadonlySet<string> = new Set<Platform>(["android", "ios", "web"]);

/** The id of a packet is this prefix and the random text of the seam; it is the nonce of the answer. */
const packetIdPrefix = "p-";

/**
 * Envelope text of contract 01: at most `maxTextChars` characters of `[A-Za-z0-9 ._+/()-]`.
 *
 * @param text - Any text.
 * @returns The text with every other character removed, cut to the cap.
 */
const envelope = (text: unknown): string =>
  String(text)
    .replaceAll(/[^\w ./+()-]/g, "")
    .slice(0, maxTextChars);

/**
 * Whether the page is a dev build or the editor's agent is on it (`dev: "auto"`).
 *
 * @param scope - The module scope.
 * @returns Whether packets go to the log.
 */
function onDevelopmentPage(scope: Scope): boolean {
  const agent: unknown = Reflect.get(globalThis, "__MOKU_GAME_AGENT__");
  if (agent !== undefined && agent !== false) return true;
  try {
    const env = scope.host?.env;
    return env?.get("NODE_ENV") === "development" || env?.get("MODE") === "development";
  } catch {
    return false;
  }
}

/**
 * The `from` block of a packet: the config and the device, each string cleaned to envelope text.
 * Read once a start: `pack` keeps it in `state.transport.from`.
 *
 * @param scope - The module scope.
 * @returns The block.
 */
function fromOf(scope: Scope): PacketFrom {
  const { config } = scope;
  const device = scope.seams.device();
  return {
    game: envelope(config.schema.game ?? ""),
    version: envelope(config.version),
    build: Number.isInteger(config.build) ? config.build : 0,
    platform: platforms.has(device.platform) ? device.platform : "web",
    os: envelope(device.os),
    // oxlint-disable-next-line unicorn/no-null -- `from.device` is `null` where the page cannot read it
    device: typeof device.device === "string" ? envelope(device.device) : null,
    // oxlint-disable-next-line unicorn/no-null -- `from.ramGb` is `null` where it is unknown
    ramGb: Number.isFinite(device.ramGb) ? device.ramGb : null,
    locale: envelope(device.locale),
    region: /^[A-Z]{2}$/.test(device.region) ? device.region : ""
  };
}

/**
 * The packet of a session: its id, the schema version, the seconds since the session began, who and
 * what sent it, and the records.
 *
 * @param scope - The module scope.
 * @param session - The open session.
 * @param from - The `from` block, already built.
 * @param records - The records of the buffer.
 * @returns The packet, before it is cut to the byte cap.
 */
function buildPacket(
  scope: Scope,
  session: SessionState,
  from: PacketFrom,
  records: Packet["records"]
): Packet {
  const { config, seams } = scope;
  return {
    packet: `${packetIdPrefix}${seams.random()}`,
    schema: config.schema.version,
    sentAfter: Math.max(0, Math.round(seams.ticks() - session.startedTicks) / secondMs),
    from,
    player: { id: session.player },
    session: { id: session.id, sample: session.sample },
    records,
    dropped: 0
  };
}

/**
 * The id of a queued packet: the nonce the signed time of its answer must carry.
 *
 * @param body - The packet's JSON text.
 * @returns The id, or `""` for a body that is not a packet.
 */
function packetIdOf(body: string): string {
  try {
    const packet: unknown = JSON.parse(body);
    return isObject(packet) && typeof packet.packet === "string" ? packet.packet : "";
  } catch {
    return "";
  }
}

/**
 * Whether a stored value is the day count of the last start: a day and a count of sends.
 *
 * @param value - The stored value.
 * @returns Whether it has the day and the count.
 */
function isStoredLast(value: unknown): value is { day: string; sent: number } {
  return isObject(value) && typeof value.day === "string" && isCount(value.sent);
}

/**
 * Builds the transport module.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for the request's timer and callbacks.
 * @param clock - The clock, which takes the signed time of an accepted answer.
 * @param records - The records module, which hands over its buffer to be packed.
 * @returns The transport module.
 */
export function createTransportApi(
  scope: Scope,
  guard: GuardApi,
  clock: Pick<ClockApi, "sample">,
  records: Pick<RecordsApi, "take">
): TransportApi {
  const { state, config, seams, transport } = scope;
  const network = state.transport.network;
  const today = () => dayOf(seams.now());
  const devLog = () =>
    transport.dev === "log" || (transport.dev === "auto" && onDevelopmentPage(scope));
  const saveControl = () => {
    const { quietUntil, pause } = network;
    writeKey(scope, "control", { control: state.transport.control, quietUntil, pause });
  };
  const keep = (queue: QueuedPacket[]) => {
    const trimmed = trimQueue(queue, transport, today());
    state.transport.queue = trimmed.queue;
    drop(state, trimmed.dropped);
    writeQueue(scope, state.transport.queue);
  };
  const remove = (entry: QueuedPacket, lost: boolean) => {
    state.transport.queue = state.transport.queue.filter(queued => queued !== entry);
    if (lost) drop(state, 1);
    writeQueue(scope, state.transport.queue);
  };
  const quietFor = (ms: number) => {
    network.quietUntil = seams.now() + ms;
    network.held = true;
    saveControl();
  };

  const loadControl = () => {
    const stored = readKey(scope, "control");
    if (!isObject(stored)) return;
    if (isControl(stored.control)) state.transport.control = stored.control;
    if (typeof stored.quietUntil === "number") network.quietUntil = stored.quietUntil;
    const pause = stored.pause;
    if (isPause(pause)) network.pause = { length: pause.length, left: pause.left };
  };

  const load: TransportApi["load"] = () => {
    // A new start reads the device again at its first pack.
    state.transport.from = undefined;

    // What the server said and the day count of the last start.
    loadControl();
    const last = readKey(scope, "last");
    if (isStoredLast(last)) {
      network.last = { day: last.day, sent: last.sent };
    }

    // The packets the last start left, cut to the limits.
    const trimmed = trimQueue(readQueue(scope), transport, today());
    state.transport.queue = trimmed.queue;
    drop(state, trimmed.dropped);

    // A pause of failed starts holds the sends and uses up one start.
    if (network.pause.left > 0) {
      network.pause = { length: network.pause.length, left: network.pause.left - 1 };
      network.held = true;
      saveControl();
    }
  };

  const pack: TransportApi["pack"] = () => {
    // Nothing to send without a session and a record.
    const session = state.sessions.session;
    if (session === undefined || state.records.buffer.length === 0) return;

    // Take the buffer; a new one fills while this packet is fitted and queued.
    state.transport.from ??= fromOf(scope);
    const from = state.transport.from;
    const taken = records.take();

    // Build the packet and cut it under the byte cap.
    const packet = buildPacket(scope, session, from, taken);
    const unreported = state.core.dropped - state.transport.reported;
    const fitted = fitPacket(packet, transport.packetBytes, unreported);
    if (fitted === undefined) {
      drop(state, taken.length);
      return;
    }
    drop(state, fitted.cuts);
    state.transport.reported = state.core.dropped;

    // A dev page logs the packet; any other page queues it.
    if (devLog()) {
      scope.log?.info("analytics:packet", fitted.body);
      return;
    }
    const entry = { day: today(), body: fitted.body, bytes: utf8Length(fitted.body) };
    keep([...state.transport.queue, entry]);
  };

  const retry = () => {
    network.pause = doubledPause(network.pause);
    network.held = true;
    saveControl();
  };

  const accept = (entry: QueuedPacket, text: string) => {
    // Read the answer; one that is not the server's counts as no answer.
    const answer = readAnswer(text);
    if (answer === undefined) {
      retry();
      return;
    }

    // Drop the packet and keep what the server said: the control and the signed time.
    remove(entry, false);
    state.transport.control = answer.control;
    if (!answer.control.collect) setOn(state, false);
    if (answer.time !== undefined) clock.sample(answer.time, packetIdOf(entry.body));

    // Reset the pause, obey the quiet time and go on with the next packet.
    network.pause = { length: 0, left: 0 };
    network.quietUntil = seams.now() + answer.control.quietHours * hourMs;
    saveControl();
    send();
  };

  // What the transport does with the packet for each outcome of its answer.
  const reactions: Record<SendOutcome, (entry: QueuedPacket, text: string) => void> = {
    accepted: accept,
    lost: entry => {
      remove(entry, true);
      send();
    },
    missing: entry => {
      remove(entry, true);
      quietFor(dayMs);
    },
    quiet: (_entry, text) => {
      quietFor(quietHoursOf(text) * hourMs);
    },
    retry: () => {
      retry();
    }
  };

  const settle = (entry: QueuedPacket, answer: { status: number; text: string } | undefined) => {
    // The request is over.
    state.transport.sending = false;

    // Read the outcome: no answer is a retry.
    const text = answer?.text ?? "";
    const outcome = answer === undefined ? "retry" : outcomeOf(answer.status);

    // Act on it, then give a forget request that waited for this answer its turn.
    reactions[outcome](entry, text);
    if (!state.transport.sending) forgetSender.send();
  };

  const forgetSender = createForgetSender(scope, guard, { devLog, after: () => send() });

  // Whether the network is closed or held, or the page logs its packets instead of sending them.
  const isHeldBack = () => !network.open || network.held || devLog();

  const send: TransportApi["send"] = () => {
    // One request at a time, and a waiting forget request goes first.
    if (state.transport.sending || forgetSender.send()) return;
    const entry = state.transport.queue[0];
    if (entry === undefined || isHeldBack()) return;

    // Stay inside the quiet period and the day's allowance.
    const now = seams.now();
    if (now < network.quietUntil) return;
    const day = dayOf(now);
    const sent = network.last.day === day ? network.last.sent : 0;
    if (sent >= transport.packetsPerDay) return;

    // Count the send, then post the packet signed with the project key.
    network.last = { day, sent: sent + 1 };
    writeKey(scope, "last", network.last);
    state.transport.sending = true;
    const url = ingestUrl(config.endpoint, config.project, sign(config.key, entry.body));
    post(scope, guard, { url, body: entry.body, done: answer => settle(entry, answer) });
  };

  return {
    load,
    pack,
    send,
    rest: () => {
      network.open = true;
      send();
    },
    flush: () => {
      pack();
      send();
    },
    clear: () => {
      state.transport.queue = [];
      writeQueue(scope, state.transport.queue);
    },
    queued: () => state.transport.queue.length
  };
}

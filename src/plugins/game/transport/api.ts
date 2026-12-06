/**
 * @file game plugin — `transport`: packs the buffer into a packet of contract 01, keeps the queue,
 * and sends one request at a time after the first `flow:rest`, at most `packetsPerDay` a day. In
 * `dev` mode a packet is one `ctx.log.info` line and is not sent. The server's word (`control`, a
 * quiet period, the pause after failed sends) is kept under `control`, the day count under `last`.
 */
import type { Packet, PacketFrom, Platform } from "../../../protocol";
import { sign } from "../../../protocol";
import { dayMs, dayOf, hourMs } from "../calendar";
import type { ClockApi } from "../clock/api";
import type { GuardApi } from "../guard/api";
import { isObject, readKey, writeKey } from "../store";
import type { QueuedPacket, Scope } from "../types";
import { createForgetSender } from "./forget";
import { fitPacket } from "./pack";
import { readQueue, trimQueue, writeQueue } from "./queue";
import {
  ingestUrl,
  isControl,
  longestPause,
  outcomeOf,
  post,
  quietHoursOf,
  readAnswer
} from "./send";

/**
 * The transport module.
 */
export type TransportApi = {
  /**
   * Reads what earlier starts left: `control`, the quiet period, the pause, the day count and the
   * queue (cut to its limits). A pause of earlier failures holds the network for this start.
   */
  load(): void;
  /**
   * Turns the buffer into a packet and puts it into the queue. Over `packetBytes` it is cut until
   * it fits, each cut counted: the trails of all but the newest error down to 10 records; ordinary
   * records, oldest first; the remaining trails down to 10; stacks down to 500 characters. Session
   * records and the errors themselves are never cut.
   */
  pack(): void;
  /** Sends the oldest queued packet when the network is open and nothing is on its way. */
  send(): void;
  /** A `flow:rest`: the first one opens the network; later ones send when something waits. */
  rest(): void;
  /** `pack`, then `send`. */
  flush(): void;
  /** Empties the queue: consent was switched off. */
  clear(): void;
  /** Packets waiting on the phone. */
  queued(): number;
};

/** The platforms of contract 01. */
const platforms: ReadonlySet<string> = new Set<Platform>(["android", "ios", "web"]);

/**
 * Envelope text of contract 01: at most 64 characters of `[A-Za-z0-9 ._+/()-]`.
 *
 * @param text - Any text.
 * @returns The text with every other character removed, cut to 64.
 */
const envelope = (text: unknown): string =>
  String(text)
    .replaceAll(/[^\w ./+()-]/g, "")
    .slice(0, 64);

/**
 * Whether a value is a whole number of at least 0.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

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
 * Builds the transport module.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for the request's timer and callbacks.
 * @param clock - The clock, which takes the signed time of an accepted answer.
 * @returns The transport module.
 */
export function createTransportApi(
  scope: Scope,
  guard: GuardApi,
  clock: Pick<ClockApi, "sample">
): TransportApi {
  const { state, config, seams, transport } = scope;
  const network = state.network;
  const today = () => dayOf(seams.now());
  const devLog = () =>
    transport.dev === "log" || (transport.dev === "auto" && onDevelopmentPage(scope));
  const saveControl = () => {
    const { quietUntil, pause } = network;
    writeKey(scope, "control", { control: state.control, quietUntil, pause });
  };
  const keep = (queue: QueuedPacket[]) => {
    const trimmed = trimQueue(queue, transport, today());
    state.queue = trimmed.queue;
    state.dropped += trimmed.dropped;
    writeQueue(scope, state.queue);
  };
  const remove = (entry: QueuedPacket, lost: boolean) => {
    state.queue = state.queue.filter(queued => queued !== entry);
    if (lost) state.dropped += 1;
    writeQueue(scope, state.queue);
  };
  const quietFor = (ms: number) => {
    network.quietUntil = seams.now() + ms;
    network.held = true;
    saveControl();
  };

  const loadControl = () => {
    const stored = readKey(scope, "control");
    if (!isObject(stored)) return;
    if (isControl(stored.control)) state.control = stored.control;
    if (typeof stored.quietUntil === "number") network.quietUntil = stored.quietUntil;
    const pause = stored.pause;
    if (isObject(pause) && isCount(pause.length) && isCount(pause.left)) {
      network.pause = { length: pause.length, left: pause.left };
    }
  };

  const load: TransportApi["load"] = () => {
    loadControl();
    const last = readKey(scope, "last");
    if (isObject(last) && typeof last.day === "string" && isCount(last.sent)) {
      network.last = { day: last.day, sent: last.sent };
    }
    const trimmed = trimQueue(readQueue(scope), transport, today());
    state.queue = trimmed.queue;
    state.dropped += trimmed.dropped;
    if (network.pause.left > 0) {
      network.pause = { length: network.pause.length, left: network.pause.left - 1 };
      network.held = true;
      saveControl();
    }
  };

  const pack: TransportApi["pack"] = () => {
    const session = state.session;
    if (session === undefined || state.buffer.length === 0) return;
    const from = fromOf(scope);
    const records = state.buffer;
    state.buffer = [];
    const packet: Packet = {
      packet: `p-${seams.random()}`,
      schema: config.schema.version,
      sentAfter: Math.max(0, Math.round(seams.ticks() - session.startedTicks) / 1000),
      from,
      player: { id: session.player },
      session: { id: session.id, sample: session.sample },
      records,
      dropped: 0
    };
    const fitted = fitPacket(packet, transport.packetBytes, state.dropped - state.reported);
    if (fitted === undefined) {
      state.dropped += records.length;
      return;
    }
    state.dropped += fitted.cuts;
    state.reported = state.dropped;
    if (devLog()) {
      scope.log?.info("analytics:packet", fitted.body);
      return;
    }
    keep([...state.queue, { day: today(), body: fitted.body }]);
  };

  const retry = () => {
    const length = Math.min(Math.max(1, network.pause.length * 2), longestPause);
    network.pause = { length, left: length - 1 };
    network.held = true;
    saveControl();
  };

  const accept = (entry: QueuedPacket, text: string) => {
    const answer = readAnswer(text);
    if (answer === undefined) {
      retry();
      return;
    }
    remove(entry, false);
    state.control = answer.control;
    if (!answer.control.collect) state.on = false;
    if (answer.time !== undefined) clock.sample(answer.time, packetIdOf(entry.body));
    network.pause = { length: 0, left: 0 };
    network.quietUntil = seams.now() + answer.control.quietHours * hourMs;
    saveControl();
    send();
  };

  const settle = (entry: QueuedPacket, answer: { status: number; text: string } | undefined) => {
    state.sending = false;
    const text = answer?.text ?? "";
    const outcome = answer === undefined ? "retry" : outcomeOf(answer.status);
    if (outcome === "accepted") accept(entry, text);
    else if (outcome === "lost") {
      remove(entry, true);
      send();
    } else if (outcome === "missing") {
      remove(entry, true);
      quietFor(dayMs);
    } else if (outcome === "quiet") quietFor(quietHoursOf(text) * hourMs);
    else retry();
    // A forget request that waited for this packet's answer goes next.
    if (!state.sending) forgetSender.send();
  };

  const forgetSender = createForgetSender(scope, guard, { devLog, after: () => send() });

  const send: TransportApi["send"] = () => {
    if (state.sending || forgetSender.send()) return;
    const entry = state.queue[0];
    if (!network.open || network.held || entry === undefined || devLog()) return;
    const now = seams.now();
    if (now < network.quietUntil) return;
    const day = dayOf(now);
    const sent = network.last.day === day ? network.last.sent : 0;
    if (sent >= transport.packetsPerDay) return;
    network.last = { day, sent: sent + 1 };
    writeKey(scope, "last", network.last);
    state.sending = true;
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
      state.queue = [];
      writeQueue(scope, state.queue);
    },
    queued: () => state.queue.length
  };
}

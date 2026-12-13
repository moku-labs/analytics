/**
 * @file The family table of contract 01: every framework record name with its fields and kinds.
 */
import { limits } from "./limits";
import type { FamilyFields } from "./types";

const noFields = Object.freeze<FamilyFields>({});

/** The most characters of the `event` of `log.unknown`. */
const logEventChars = 64;

/**
 * The `event` of `log.unknown`: the event of a log entry the schema does not know, as code and the
 * engine write it (`assets: texture is not loaded yet`), 1 to 64 characters of
 * `[A-Za-z0-9_ :.,-]`. Anything else is left out on the phone and dropped as a field on the server.
 *
 * @example
 * logEventPattern.test("renderer: no texture for asset key"); // true
 * logEventPattern.test("{ secret }"); // false
 */
export const logEventPattern = new RegExp(`^[\\w :.,-]{1,${logEventChars}}$`);

/**
 * The `state` of `session.start` and `session.end`: where the player is in the game, as the game's
 * own function builds it, 1 to 160 characters of `[A-Za-z0-9 :.,/-]` (no `_`). The package does not
 * read it.
 *
 * @example
 * statePattern.test("L12 X15 E05:4/tea T:done"); // true
 * statePattern.test("L12_X15"); // false
 */
export const statePattern = new RegExp(`^[A-Za-z0-9 :.,/-]{1,${limits.stateChars}}$`);

/**
 * Whether a value is a state text: a string of 1 to 160 characters of letters, digits, space and
 * `: . , / -`. A value that is not a string is never one (a pattern would test its text).
 *
 * @param value - The value.
 * @returns Whether it is a state text.
 * @example
 * isStateText("L12 X15 E05:4/tea T:done"); // true
 * isStateText("L12_X15"); // false
 */
export function isStateText(value: unknown): value is string {
  return typeof value === "string" && statePattern.test(value);
}

const progressFields = Object.freeze<FamilyFields>({
  track: { list: "track" },
  step: { list: "step" },
  attempt: "number"
});

const economyFields = Object.freeze<FamilyFields>({
  currency: { list: "currency" },
  sum: "number",
  where: { list: "place" },
  balance: "number"
});

const offerFields = Object.freeze<FamilyFields>({
  offer: { list: "offer" },
  where: { list: "place" }
});

const purchaseFields = Object.freeze<FamilyFields>({
  product: { list: "product" },
  reason: "identifier",
  offer: { list: "offer" }
});

const errorFields = Object.freeze<FamilyFields>({
  type: { text: 120 },
  message: { text: 300 },
  stack: { text: 2000 },
  handled: "boolean",
  context: "context",
  screen: "identifier"
});

const perfFields = Object.freeze<FamilyFields>({
  fps: "number",
  slowShare: "number",
  textureMb: "number",
  screen: "identifier"
});

/**
 * The family table: framework record name -> its fields and kinds. A `{ list }` kind takes a value
 * from the schema's list, a `{ text }` kind is text from code cut to that many characters (N6), an
 * `"identifier"` is at most 64 characters of `[A-Za-z0-9._/-]`, a `"context"` is the trimmed game
 * state of an error (`ErrorContext`). `session.end.seconds` is the session's time in the
 * foreground; `session.end.ago` the seconds from the last write of a killed session's note to the
 * start that closes it, sent only on the late end (the own end of a session never has it), and no
 * cell is made from it; `log.unknown.event` the name of the log event, never its data. `log.<event>` names
 * other than `log.unknown` and the free `game.*` events come from the schema.
 * `session.start.state` and `session.end.state` are where the player is in the game, a text the
 * game's own function builds; the package checks its length, its alphabet and that it does not
 * hold the player id, and does not read it.
 *
 * @example
 * families["error.exception"]?.message; // { text: 300 }
 */
export const families: Readonly<Record<string, FamilyFields>> = Object.freeze({
  "session.start": Object.freeze({
    firstScreenMs: "number",
    clock: ["server", "counter", "device"],
    state: { text: limits.stateChars }
  }),
  "session.end": Object.freeze({
    status: ["ok", "exited", "unhandled", "crashed", "abnormal"],
    screen: "identifier",
    session: "identifier",
    seconds: "number",
    ago: "number",
    state: { text: limits.stateChars }
  }),
  "session.background": noFields,
  "session.resume": noFields,
  "progress.start": progressFields,
  "progress.complete": progressFields,
  "progress.fail": progressFields,
  "economy.earn": economyFields,
  "economy.spend": economyFields,
  "economy.blocked": economyFields,
  "offer.shown": offerFields,
  "offer.opened": offerFields,
  "offer.closed": offerFields,
  "purchase.started": purchaseFields,
  "purchase.done": purchaseFields,
  "purchase.failed": purchaseFields,
  "purchase.cancelled": purchaseFields,
  "error.exception": errorFields,
  "error.rejection": errorFields,
  "error.flow": errorFields,
  "error.gpu-lost": errorFields,
  "log.unknown": Object.freeze({ event: { text: logEventChars } }),
  "perf.summary": perfFields,
  "perf.slow-screen": perfFields,
  "support.opened": noFields
});

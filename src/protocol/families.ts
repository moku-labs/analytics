/**
 * @file The family table of contract 01: every framework record name with its fields and kinds.
 */
import type { FamilyFields } from "./types";

const noFields = Object.freeze<FamilyFields>({});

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
 * state of an error (`ErrorContext`). `log.<event>` names other than
 * `log.unknown` and the free `game.*` events come from the schema.
 *
 * @example
 * families["error.exception"]?.message; // { text: 300 }
 */
export const families: Readonly<Record<string, FamilyFields>> = Object.freeze({
  "session.start": Object.freeze({
    firstScreenMs: "number",
    clock: ["server", "counter", "device"]
  }),
  "session.end": Object.freeze({
    status: ["ok", "exited", "unhandled", "crashed", "abnormal"],
    screen: "identifier",
    session: "identifier"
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
  "log.unknown": noFields,
  "perf.summary": perfFields,
  "perf.slow-screen": perfFields,
  "support.opened": noFields
});

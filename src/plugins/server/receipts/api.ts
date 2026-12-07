/**
 * @file The receipts module (build stage 7): project, signature, rate limit, the day's receipt
 * budget, the store check, then one upsert of `receipts` keyed by the hash of the purchase id. The
 * proof is never stored or logged, and nothing here reads the player's analytics switch.
 */
import type { D1, WorkerEnv } from "@moku-labs/worker";
import { limits } from "../../../protocol";
import { dayOf } from "../calendar";
import {
  answerJson,
  notConfigured,
  overRateLimit,
  projectOf,
  rateLimitSeconds,
  readCapped,
  signedByProject
} from "../http";
import { warnOnce } from "../state";
import type {
  ProjectRow,
  ProjectsModule,
  ReceiptRequest,
  ReceiptsApi,
  ReceiptVerdict,
  ServerContext
} from "../types";
import { verifyApple } from "./apple";
import { verifyGoogle } from "./google";
import type { GoogleFetch, TokenCache } from "./google-token";
import { countCheck, isWithinWindow, record, usedToday } from "./ledger";
import { readRequest } from "./request";
import { within } from "./wait";

/**
 * A store's verdict on a proof, before the duplicate check. `purchasedAt` is the purchase time of
 * the store's verified answer (never of the game's body), in ms since the epoch.
 *
 * @example
 * const check: StoreCheck = { verdict: "valid", purchase: "2000000812345678", purchasedAt: 1796385600000 };
 */
export type StoreCheck =
  | { verdict: "valid"; purchase: string; purchasedAt: number }
  | { verdict: "invalid" }
  | { verdict: "unverified" };

/**
 * What a store's answer must match: the project's app identifiers (in their stored order) and the
 * product the game asked about.
 *
 * @example
 * const expected: StoreExpect = { apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"], product: "crystals.small" };
 */
export type StoreExpect = {
  /** The project's app identifiers, the release id first. */
  apps: string[];
  /** The product of the request. */
  product: string;
};

/**
 * The store calls, as seams so tests use fakes.
 *
 * @example
 * const fakes: Verifiers = { apple: async () => ({ verdict: "invalid" }), google: async () => ({ verdict: "unverified" }) };
 */
export type Verifiers = {
  /** Checks an Apple signed transaction against the project's apps and the product. */
  apple(proof: string, expected: StoreExpect): Promise<StoreCheck>;
  /** Checks a Google purchase token with the service-account secret, done by `deadline` (ms). */
  google(
    proof: string,
    expected: StoreExpect,
    serviceAccount: string,
    deadline: number
  ): Promise<StoreCheck>;
};

/**
 * The network and the clock of the real store calls.
 *
 * @example
 * const seams: VerifierSeams = { fetch: (input, init) => fetch(input, init), now: () => Date.now() };
 */
export type VerifierSeams = {
  /** The network of the Google check. */
  fetch: GoogleFetch;
  /** The clock, ms. */
  now: () => number;
};

/** The network and the clock of a worker: the global `fetch` and `Date.now`, both read at call time. */
const defaultSeams: VerifierSeams = Object.freeze({
  fetch: (input: string, init: RequestInit) => fetch(input, init),
  now: () => Date.now()
});

/**
 * The real store calls: Apple's signed transaction is checked offline against the pinned root,
 * Google's purchase token with the Play Developer API, its access token kept in `ctx.state.google`.
 * The default network calls the global `fetch` at call time (a detached `fetch` throws "Illegal
 * invocation" on Workers). Tests pass fakes of `Verifiers`, or a fake network here.
 *
 * @param ctx - The plugin context: its state keeps the Google token, its log the warnings.
 * @param seams - The network and the clock.
 * @returns The store calls.
 */
export function createVerifiers(
  ctx: ServerContext,
  seams: VerifierSeams = defaultSeams
): Verifiers {
  const cache: TokenCache = {
    get: () => ctx.state.google,
    set: value => {
      ctx.state.google = value;
    }
  };
  const warn = (event: string) => warnOnce(ctx, event);
  return {
    apple: (proof, expected) => verifyApple(proof, expected),
    google: (proof, expected, account, deadline) =>
      verifyGoogle(proof, expected, account, { ...seams, cache, deadline, warn })
  };
}

/**
 * The name of the secret that holds the Google service account: its JSON.
 *
 * @example
 * ctx.env.get(googleAccountSecret); // '{"client_email":"…","private_key":"…"}'
 */
export const googleAccountSecret = "ANALYTICS_GOOGLE_SERVICE_ACCOUNT";

/** A request that passed the layers: its project row and its body. */
type Passed = { project: string; row: ProjectRow; receipt: ReceiptRequest };

/** The module's dependencies. */
type Parts = { ctx: ServerContext; projects: ProjectsModule; verify: Verifiers };

/** Where a decision happens: the game's database, the time and its UTC day. */
type Moment = { database: D1.D1DatabaseApi; now: number; today: string };

/**
 * A refusal with an error code.
 *
 * @param status - The HTTP status.
 * @param error - The code.
 * @returns The refusal.
 */
function refused(status: number, error: string): { refused: Response } {
  return { refused: answerJson(status, { error }) };
}

/**
 * The layers in the order of contract 02: the body under its cap (`413`), the project (`404`), the
 * signature (`401`), the rate limit (`429`) and the body's shape (`400`). None reads a database
 * but the shared project row, and none writes.
 *
 * @param parts - The dependencies.
 * @param env - The request's bindings.
 * @param request - The request.
 * @returns The refusal, or the project and the checked body.
 */
async function pass(
  parts: Parts,
  env: WorkerEnv,
  request: Request
): Promise<Passed | { refused: Response }> {
  const { ctx, projects } = parts;

  // Refuse a body over the cap, an unknown or paused project, and a bad signature.
  const bytes = await readCapped(request, limits.packetBytes);
  if (!bytes) return refused(413, "too-large");
  const url = new URL(request.url);
  const project = projectOf(url, "receipt");
  const found = await projects.lookup(env, project);
  if (!found || found.row.status === "paused") return refused(404, "unknown-project");
  const sig = url.searchParams.get("sig") ?? "";
  if (!(await signedByProject(bytes, sig, found.row.keys))) return refused(401, "bad-signature");

  // Refuse a request over the rate limit, telling when to retry.
  if (await overRateLimit(env, ctx.config.rateLimit, project, request)) {
    const headers = { "retry-after": String(rateLimitSeconds) };
    return { refused: answerJson(429, { error: "rate-limit" }, headers) };
  }

  // Refuse a body of the wrong shape; pass the rest.
  const receipt = readRequest(bytes);
  return receipt ? { project, row: found.row, receipt } : refused(400, "bad-input");
}

/**
 * Asks Google about a proof, with the service-account secret; without the secret nothing is asked.
 *
 * @param parts - The dependencies.
 * @param receipt - The checked body.
 * @param expected - The project's apps and the product.
 * @param deadline - The time by which every call must be done, ms.
 * @returns Google's verdict, or `unverified` without the secret.
 */
async function askGoogle(
  parts: Parts,
  receipt: ReceiptRequest,
  expected: StoreExpect,
  deadline: number
): Promise<StoreCheck> {
  const { ctx, verify } = parts;
  const account = ctx.env.get(googleAccountSecret);
  if (account === undefined) {
    warnOnce(ctx, "analytics:no-google-account");
    return { verdict: "unverified" };
  }
  return verify.google(receipt.proof, expected, account, deadline);
}

/**
 * Asks the proof's store. A project with no app identifiers cannot be checked and asks nothing. A
 * store that throws, rejects or does not answer in `limits.requestMs` (the time the game waits for
 * the whole call) could not check: `unverified`; the Google check gets the same moment as its
 * deadline, so none of its calls runs on after the wait. Google needs its service-account secret;
 * without it nothing is asked.
 *
 * @param parts - The dependencies.
 * @param receipt - The checked body.
 * @param apps - The project's app identifiers.
 * @returns The store's verdict.
 */
async function askStore(
  parts: Parts,
  receipt: ReceiptRequest,
  apps: string[]
): Promise<StoreCheck> {
  const { ctx, verify } = parts;

  // Without apps there is nothing to check the proof against.
  if (apps.length === 0) {
    warnOnce(ctx, "analytics:no-apps");
    return { verdict: "unverified" };
  }

  // One call, to the store the proof came from; Google gets the wait's end as its deadline.
  const expected: StoreExpect = { apps, product: receipt.product };
  const deadline = Date.now() + limits.requestMs;
  const call = async (): Promise<StoreCheck> =>
    receipt.store === "apple"
      ? verify.apple(receipt.proof, expected)
      : askGoogle(parts, receipt, expected, deadline);

  // Race the call against the wait; a store that does not answer in time could not check.
  const answer = await within(call(), limits.requestMs);
  if (!answer) warnOnce(ctx, "analytics:receipt-store-failed");
  return answer ?? { verdict: "unverified" };
}

/**
 * The steps of a decision, which may throw: the budget, the store, the window, the write or the
 * count.
 *
 * @param parts - The dependencies.
 * @param env - The request's bindings.
 * @param passed - The project and the checked body.
 * @param moment - The game's database, the time and the day.
 * @returns The verdict.
 */
async function settle(
  parts: Parts,
  env: WorkerEnv,
  passed: Passed,
  moment: Moment
): Promise<ReceiptVerdict> {
  const { ctx } = parts;
  const { database, now, today } = moment;

  // Past the day's budget nothing is asked.
  if ((await usedToday(database, env, today)) >= passed.row.limits.receipts) return "unverified";

  // Ask the store; a purchase inside the window is recorded once.
  const checked = await askStore(parts, passed.receipt, passed.row.apps);
  if (checked.verdict === "valid" && isWithinWindow(checked.purchasedAt, now)) {
    const { store, product } = passed.receipt;
    const day = dayOf(checked.purchasedAt);
    return record(database, env, today, { purchase: checked.purchase, store, product, day });
  }

  // Any other check is counted, so it moves the day's budget: a valid proof of a purchase past the
  // window is told `unverified` and writes no receipt.
  const verdict = checked.verdict === "valid" ? "unverified" : checked.verdict;
  await countCheck(database, env, today, verdict).catch(() => {
    warnOnce(ctx, "analytics:receipt-failed");
  });
  return verdict;
}

/**
 * The verdict of a passed request: the day's budget, the store, the 30-day rule, then the write.
 * Past the budget nothing is asked and nothing is written; a purchase date more than 30 days back
 * is `unverified`, counted like any unverified check, and writes no receipt. A database that refuses a write is `unverified` too (a
 * counter that cannot be written does not change the verdict of an `invalid` or `unverified`).
 *
 * @param parts - The dependencies.
 * @param env - The request's bindings.
 * @param passed - The project and the checked body.
 * @returns The verdict.
 */
async function decide(parts: Parts, env: WorkerEnv, passed: Passed): Promise<ReceiptVerdict> {
  const { ctx, projects } = parts;
  const now = Date.now();
  const moment: Moment = { database: projects.db(passed.project), now, today: dayOf(now) };

  try {
    return await settle(parts, env, passed, moment);
  } catch {
    warnOnce(ctx, "analytics:receipt-failed");
    return "unverified";
  }
}

/**
 * Builds the receipts module over the store calls: the real ones of `createVerifiers` unless a
 * caller passes others.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param verify - The store calls.
 * @returns The module.
 */
export function createReceiptsApi(
  ctx: ServerContext,
  projects: ProjectsModule,
  verify: Verifiers = createVerifiers(ctx)
): ReceiptsApi {
  const parts: Parts = { ctx, projects, verify };
  return {
    check: async (env, request) => {
      if (ctx.config.shared === "") return notConfigured(ctx);
      try {
        const passed = await pass(parts, env, request);
        if ("refused" in passed) return passed.refused;
        return answerJson(200, { verdict: await decide(parts, env, passed) });
      } catch {
        warnOnce(ctx, "analytics:receipt-unavailable");
        return answerJson(503, { error: "unavailable" });
      }
    }
  };
}

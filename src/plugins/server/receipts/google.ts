/**
 * @file The Google check: one question to the Android Publisher API,
 * `purchases.productsv2.getproductpurchasev2`, with the access token of `google-token.ts`. The
 * token does not say which app it belongs to and the game does not send one, so the project's
 * apps are asked in their stored order (the release id first) until one knows the token. The
 * server only reads: it never acknowledges, consumes or refunds a purchase. Every call runs inside
 * the check's deadline; an outage, a refused token or a body that cannot be read is `unverified`,
 * never `invalid`.
 */
import type { StoreCheck, StoreExpect } from "./api";
import { accessToken, callWithin, type GoogleSeams, objectOfBody } from "./google-token";

/** The applications of the Android Publisher API v3. */
const applicationsUrl = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

/** The verdict when the store could not be asked or its answer could not be read. */
const unverified: StoreCheck = { verdict: "unverified" };

/** The verdict when the store says the purchase is cancelled, of another product, or a token no app knows. */
const notGenuine: StoreCheck = { verdict: "invalid" };

/** The fields of a `ProductPurchaseV2` this check reads; nothing else is read. */
type PurchaseV2 = {
  purchaseStateContext?: { purchaseState?: unknown } | null;
  purchaseCompletionTime?: unknown;
  productLineItem?: unknown;
};

/**
 * The URL of a purchase token of one app; no product in the path.
 *
 * @param app - The package name.
 * @param token - The purchase token.
 * @returns The URL, each path part encoded.
 */
function purchaseUrl(app: string, token: string): string {
  return `${applicationsUrl}/${encodeURIComponent(app)}/purchases/productsv2/tokens/${encodeURIComponent(token)}`;
}

/**
 * Whether a line item names a product.
 *
 * @param item - One entry of `productLineItem`.
 * @param product - The product.
 * @returns Whether its `productId` is the product.
 */
function namesProduct(item: unknown, product: string): boolean {
  return (
    typeof item === "object" && item !== null && "productId" in item && item.productId === product
  );
}

/**
 * The verdict of a `200` answer: `PURCHASED` with a line item of the product is `valid` (the token
 * is the purchase id, the completion time the date), `PURCHASED` without one and `CANCELLED` are
 * `invalid`, anything else (`PENDING`, a state Google adds, a body that cannot be read) is
 * `unverified`.
 *
 * @param body - The answer's JSON object, or `undefined`.
 * @param token - The purchase token.
 * @param product - The product the game asked about.
 * @returns The verdict.
 */
function verdictOf(body: object | undefined, token: string, product: string): StoreCheck {
  if (!body) return unverified;
  const { purchaseStateContext, purchaseCompletionTime, productLineItem } = body as PurchaseV2;

  // Read the state: a cancelled purchase is not genuine, a state other than purchased is unknown.
  const state = purchaseStateContext?.purchaseState;
  if (state === "CANCELLED") return notGenuine;
  if (state !== "PURCHASED") return unverified;

  // A purchase of another product is not genuine.
  const items = Array.isArray(productLineItem) ? productLineItem : [];
  if (!items.some(item => namesProduct(item, product))) return notGenuine;

  // The completion time is the purchase date; one that cannot be read cannot be checked.
  const purchasedAt =
    typeof purchaseCompletionTime === "string" ? Date.parse(purchaseCompletionTime) : Number.NaN;
  if (!Number.isFinite(purchasedAt)) return unverified;
  return { verdict: "valid", purchase: token, purchasedAt };
}

/** The statuses about the caller (`401`, `403`) or the rate (`429`), not about the token. */
const callerStatuses: ReadonlySet<number> = new Set([401, 403, 429]);

/**
 * Whether a status is a client error: a `4xx`.
 *
 * @param status - The HTTP status.
 * @returns Whether it is in `400` to `499`.
 */
function isClientError(status: number): boolean {
  return status >= 400 && status < 500;
}

/**
 * Whether a status says that this app does not know the token: a `4xx` that is not about the
 * caller (`401`, `403`) or the rate (`429`). The next app is asked.
 *
 * @param status - The HTTP status.
 * @returns Whether to ask the next app.
 */
function isUnknownHere(status: number): boolean {
  return isClientError(status) && !callerStatuses.has(status);
}

/**
 * The steps of one check, which may throw.
 *
 * @param proof - The purchase token.
 * @param expected - The project's apps and the product.
 * @param account - The service-account secret.
 * @param seams - The network, the clock, the token cache and the deadline.
 * @returns The verdict.
 */
async function check(
  proof: string,
  expected: StoreExpect,
  account: string,
  seams: GoogleSeams
): Promise<StoreCheck> {
  if (expected.apps.length === 0 || seams.deadline <= seams.now()) return unverified;
  const token = await accessToken(account, seams);
  if (token === undefined) return unverified;

  // Ask the apps in order; stop at the first answer that is not "this app does not know it".
  for (const app of expected.apps) {
    const response = await callWithin(seams, purchaseUrl(app, proof), {
      headers: { authorization: `Bearer ${token}` }
    });
    if (!response) return unverified;
    if (response.status === 200) {
      return verdictOf(await objectOfBody(response), proof, expected.product);
    }
    // A refused token is dropped, so the next check asks for a new one.
    if (response.status === 401) seams.cache.set(undefined);
    if (!isUnknownHere(response.status)) return unverified;
  }
  return notGenuine;
}

/**
 * Verifies a Google purchase token with the Play Developer API v2 method and reads its completion
 * time. `valid` needs a purchase in state `PURCHASED` with a line item of the product; `invalid` is
 * a cancelled purchase, a purchase of another product, or a token that every app of the project
 * answered with a `4xx` other than `401`, `403` and `429`. A secret that is not a service account,
 * a `401`, `403`, `429` or `5xx`, a network failure, the deadline and a body that cannot be read are
 * `unverified`. Never throws.
 *
 * @param proof - The purchase token the store handed the game; also the purchase id.
 * @param expected - The project's apps (asked in order) and the product the game asked about.
 * @param account - The JSON of `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`.
 * @param seams - The network, the clock, the token cache, the deadline and the warning.
 * @returns The verdict.
 */
export async function verifyGoogle(
  proof: string,
  expected: StoreExpect,
  account: string,
  seams: GoogleSeams
): Promise<StoreCheck> {
  try {
    return await check(proof, expected, account, seams);
  } catch {
    return unverified;
  }
}

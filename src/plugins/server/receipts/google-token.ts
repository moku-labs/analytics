/**
 * @file The access token of the Google check (Google, "Using OAuth 2.0 for Server to Server
 * Applications"): a JWT signed with the service account's private key (RS256), exchanged at the
 * token endpoint, and kept with the imported key in the isolate's state until 60 s before it
 * expires, so an isolate signs about once an hour. Every call runs inside the check's deadline.
 * Nothing of the key, the JWT or the token is logged or stored.
 */
import { base64url, utf8 } from "../../../protocol";
import type { GoogleToken } from "../types";

/**
 * Google's OAuth 2.0 token endpoint, also the `aud` of the JWT.
 *
 * @example
 * await fetch(tokenUrl, { method: "POST", body: form }); // { access_token: "ya29.…", expires_in: 3599 }
 */
export const tokenUrl = "https://oauth2.googleapis.com/token";

/** The scope of the Android Publisher API. */
const publisherScope = "https://www.googleapis.com/auth/androidpublisher";

/** The grant of a signed JWT. */
const jwtGrant = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** The life the JWT asks for, in seconds: Google's longest, one hour. */
const jwtSeconds = 3600;

/** Milliseconds in a second. */
const msPerSecond = 1000;

/** A token is used until this many seconds before Google says it expires. */
const marginSeconds = 60;

/** The life taken for an answer that names none: the margin, so the token is used once. */
const defaultLifeSeconds = marginSeconds;

/** The warning of a secret that is not a usable service account. */
const badAccount = "analytics:bad-google-account";

/**
 * The network of the Google check: `fetch` with a URL text.
 */
export type GoogleFetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Where the isolate keeps its Google token: `ctx.state.google`.
 */
export type TokenCache = {
  /** The kept token, or `undefined`. */
  get(): GoogleToken | undefined;
  /** Keeps a token, or drops it with `undefined`. */
  set(value: GoogleToken | undefined): void;
};

/**
 * What one Google check runs on: the network, the clock, the token cache, the time by which every
 * call must be done, and the warning of a bad secret.
 */
export type GoogleSeams = {
  /** The network. */
  fetch: GoogleFetch;
  /** The clock, ms. */
  now: () => number;
  /** The isolate's token. */
  cache: TokenCache;
  /** When the check gives up, ms: no call starts after it, and each call is aborted at it. */
  deadline: number;
  /** Tells a warning once per isolate. */
  warn: (event: string) => void;
};

/** The fields of a service-account JSON this check reads. */
type ServiceAccountJson = { client_email?: unknown; private_key?: unknown };

/** The fields of the token endpoint's answer this check reads. */
type TokenAnswer = { access_token?: unknown; expires_in?: unknown };

/**
 * The email and the PEM key of a service-account secret.
 *
 * @param text - The secret.
 * @returns Both, or `undefined` when the secret is not such a JSON.
 */
function accountOf(text: string): { email: string; pem: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { client_email: email, private_key: pem } = value as ServiceAccountJson;
  if (typeof email !== "string" || email === "" || typeof pem !== "string") return undefined;
  return { email, pem };
}

/**
 * Imports a PEM private key (PKCS#8): the DER is the base64 of the text between the armour lines.
 *
 * @param pem - The key.
 * @returns The key for RS256 signatures, or `undefined` when it does not import.
 */
async function keyOf(pem: string): Promise<CryptoKey | undefined> {
  try {
    const body = pem.replaceAll(/-----[^-]+-----/g, "").replaceAll(/\s/g, "");
    const der = Uint8Array.from(atob(body), character => character.codePointAt(0) ?? 0);
    return await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
  } catch {
    return undefined;
  }
}

/**
 * One part of a JWT: base64url of the JSON.
 *
 * @param value - The header or the claims.
 * @returns The part.
 */
function encodedPart(value: object): string {
  return base64url(utf8(JSON.stringify(value)));
}

/**
 * The signed JWT that asks for a token of the Android Publisher scope.
 *
 * @param key - The service account's key.
 * @param email - The service account's email.
 * @param now - The time, ms.
 * @returns The JWT.
 */
async function assertionOf(key: CryptoKey, email: string, now: number): Promise<string> {
  const iat = Math.floor(now / msPerSecond);
  const claims = { iss: email, scope: publisherScope, aud: tokenUrl, iat, exp: iat + jwtSeconds };
  const input = `${encodedPart({ alg: "RS256", typ: "JWT" })}.${encodedPart(claims)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

/**
 * Starts one call inside the check's deadline: no call when the deadline has passed, and the call
 * aborted when it is reached.
 *
 * @param seams - The check's seams.
 * @param url - The URL.
 * @param init - The request, without its signal.
 * @returns The answer, or `undefined` when no time is left.
 */
export async function callWithin(
  seams: GoogleSeams,
  url: string,
  init: RequestInit
): Promise<Response | undefined> {
  const left = seams.deadline - seams.now();
  if (left <= 0) return undefined;
  return seams.fetch(url, { ...init, signal: AbortSignal.timeout(left) });
}

/**
 * The JSON object of an answer's body.
 *
 * @param response - The answer.
 * @returns The object, or `undefined` for a body that is not a JSON object.
 * @example
 * await objectOfBody(new Response('{"purchaseStateContext":{"purchaseState":"PURCHASED"}}')); // { purchaseStateContext: { purchaseState: "PURCHASED" } }
 * await objectOfBody(new Response("<html>")); // undefined
 */
export async function objectOfBody(response: Response): Promise<object | undefined> {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Exchanges a signed JWT for a token at the token endpoint.
 *
 * @param seams - The check's seams.
 * @param key - The service account's key.
 * @param email - The service account's email.
 * @param now - The time of the exchange, ms.
 * @returns The token and its life in seconds (the default life for an answer without one), or
 * `undefined` when the endpoint gave no token.
 */
async function exchange(
  seams: GoogleSeams,
  key: CryptoKey,
  email: string,
  now: number
): Promise<{ token: string; life: number } | undefined> {
  // Send the signed JWT as a form.
  const form = new URLSearchParams({
    grant_type: jwtGrant,
    assertion: await assertionOf(key, email, now)
  });
  const response = await callWithin(seams, tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });
  if (response?.status !== 200) return undefined;

  // Read the token and its life from the answer.
  const { access_token: token, expires_in: seconds } = ((await objectOfBody(response)) ??
    {}) as TokenAnswer;
  if (typeof token !== "string" || token === "") return undefined;
  const life =
    typeof seconds === "number" && Number.isFinite(seconds) ? seconds : defaultLifeSeconds;
  return { token, life };
}

/**
 * The access token of the check: the kept one while it lives, else a new one from the token
 * endpoint, kept until 60 s before `expires_in` runs out. A secret that is not a service account
 * (no `client_email` or `private_key`, a key that does not import) asks nothing and warns once.
 * An exchange that fails keeps nothing, not even the key.
 *
 * @param account - The text of `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`.
 * @param seams - The check's seams.
 * @returns The token, or `undefined` when none could be had.
 */
export async function accessToken(
  account: string,
  seams: GoogleSeams
): Promise<string | undefined> {
  const parsed = accountOf(account);
  if (!parsed) {
    seams.warn(badAccount);
    return undefined;
  }

  // Use the kept token while it lives, and the kept key of the same account.
  const kept = seams.cache.get()?.email === parsed.email ? seams.cache.get() : undefined;
  if (kept && seams.now() < kept.until) return kept.token;
  const key = kept?.key ?? (await keyOf(parsed.pem));
  if (!key) {
    seams.warn(badAccount);
    return undefined;
  }
  seams.cache.set(undefined);

  // Exchange a signed JWT for a token.
  const now = seams.now();
  const exchanged = await exchange(seams, key, parsed.email, now);
  // A failed exchange keeps nothing, not even the key: the cache was emptied above.
  if (!exchanged) return undefined;

  // Keep it until the margin before it expires; an answer without a life is used once.
  const { token, life } = exchanged;
  const until = now + (life - marginSeconds) * msPerSecond;
  seams.cache.set({ key, email: parsed.email, token, until });
  return token;
}

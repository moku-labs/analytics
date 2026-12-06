/**
 * @file What the receipts module keeps in the game database (contract 04 `receipts`, `counters`):
 * one row per purchase keyed by the hash of the store's purchase id, the day's verdict counters
 * that the day's receipt budget counts, and the 30-day life of a row (delta spec H). No proof, no
 * account data.
 */
import type { D1, WorkerEnv } from "@moku-labs/worker";
import { base64url, sha256, utf8 } from "../../../protocol";
import { receiptDays } from "../bounds";
import { addDays, dayOf } from "../calendar";
import { rowsOf } from "../sql";
import type { ReceiptVerdict } from "../types";

/**
 * The `counters` name of one verdict. The sum of the four names of a day is the day's checks, which
 * `limits.receipts` caps; `quality.summary` reads the same names.
 *
 * @param verdict - The verdict.
 * @returns The counter name.
 * @example
 * counterName("duplicate"); // "receipts.duplicate"
 */
export function counterName(verdict: ReceiptVerdict): string {
  return `receipts.${verdict}`;
}

/**
 * Whether a purchase date is inside the 30 days: its UTC day is not before the day 30 days back.
 * The same day-by-day rule that deletes a row, so a row goes the day a proof of it stops being
 * accepted. A date that is not a finite number is outside.
 *
 * @param purchasedAt - The purchase time the store's verified answer carries, ms since the epoch.
 * @param now - Server time, ms.
 * @returns Whether the proof may be recorded.
 * @example
 * isWithinWindow(Date.UTC(2026, 10, 5, 23), Date.UTC(2026, 11, 5, 3)); // true: 30 days back
 */
export function isWithinWindow(purchasedAt: number, now: number): boolean {
  if (!Number.isFinite(purchasedAt)) return false;
  return dayOf(purchasedAt) >= addDays(dayOf(now), -receiptDays);
}

/**
 * The key of a purchase: base64url of the SHA-256 of the store's purchase id.
 *
 * @param purchase - The store's purchase id (Apple's transaction id, Google's purchase token).
 * @returns The hash.
 * @example
 * hashOf("2000000812345678"); // 43 characters, the same for the same id
 */
export function hashOf(purchase: string): string {
  return base64url(sha256(utf8(purchase)));
}

/**
 * Receipt checks counted today: the sum of the four verdict counters.
 *
 * @param database - The game database.
 * @param env - The request's bindings.
 * @param day - Server UTC day.
 * @returns The checks so far today.
 * @example
 * if ((await usedToday(database, env, "2026-12-05")) >= limits.receipts) return "unverified";
 */
export async function usedToday(
  database: D1.D1DatabaseApi,
  env: WorkerEnv,
  day: string
): Promise<number> {
  const verdicts = ["valid", "duplicate", "invalid", "unverified"] as const;
  const names = verdicts.map(verdict => counterName(verdict));
  const found = await database.first<{ used: number }>(
    env,
    `SELECT COALESCE(SUM(value), 0) AS used FROM counters WHERE day = ? AND name IN (${names.map(() => "?").join(", ")})`,
    day,
    ...names
  );
  return found?.used ?? 0;
}

/**
 * Counts one check that has no purchase to record (`invalid`, `unverified`): one counter row.
 *
 * @param database - The game database.
 * @param env - The request's bindings.
 * @param day - Server UTC day.
 * @param verdict - `invalid` or `unverified`.
 * @example
 * await countCheck(database, env, "2026-12-05", "invalid");
 */
export async function countCheck(
  database: D1.D1DatabaseApi,
  env: WorkerEnv,
  day: string,
  verdict: "invalid" | "unverified"
): Promise<void> {
  await database.run(
    env,
    "INSERT INTO counters (day, name, value) VALUES (?, ?, 1) ON CONFLICT (day, name) DO UPDATE SET value = value + 1",
    day,
    counterName(verdict)
  );
}

/** What a confirmed purchase is recorded with. */
export type Purchase = {
  /** The store's purchase id; only its hash is stored. */
  purchase: string;
  /** `apple` or `google`. */
  store: string;
  /** The product the game named. */
  product: string;
  /** The purchase day, UTC (`receipts.day`). */
  day: string;
};

/**
 * Records a confirmed purchase in one `batch()`: one upsert of `receipts` keyed by the hash (a new
 * row is `valid` with `seen` 1, an existing one `duplicate` with `seen + 1`) and the day's counter
 * of the verdict that came out. Two written rows.
 *
 * @param database - The game database.
 * @param env - The request's bindings.
 * @param today - Server UTC day, for the counter.
 * @param purchase - The purchase.
 * @returns `valid` for a new purchase, `duplicate` for one seen before.
 * @example
 * await record(database, env, "2026-12-05", { purchase: "2000000812345678", store: "apple", product: "crystals.small", day: "2026-12-04" }); // "valid"
 */
export async function record(
  database: D1.D1DatabaseApi,
  env: WorkerEnv,
  today: string,
  purchase: Purchase
): Promise<"valid" | "duplicate"> {
  const raw = database.prepare(env);
  const key = hashOf(purchase.purchase);

  // Upsert the purchase and count its verdict in one batch.
  const [upsert] = await raw.batch([
    raw
      .prepare(
        "INSERT INTO receipts (purchase, store, product, verdict, day, seen) VALUES (?, ?, ?, 'valid', ?, 1) ON CONFLICT (purchase) DO UPDATE SET verdict = 'duplicate', seen = seen + 1 RETURNING seen"
      )
      .bind(key, purchase.store, purchase.product, purchase.day),
    raw
      .prepare(
        "INSERT INTO counters (day, name, value) SELECT ?1, CASE WHEN (SELECT seen FROM receipts WHERE purchase = ?2) = 1 THEN 'receipts.valid' ELSE 'receipts.duplicate' END, 1 WHERE true ON CONFLICT (day, name) DO UPDATE SET value = value + 1"
      )
      .bind(today, key)
  ]);

  // The upsert's `seen` says whether the purchase is new.
  const [row] = rowsOf<{ seen: number }>(upsert);
  return row?.seen === 1 ? "valid" : "duplicate";
}

/**
 * @file The fixed limits of the protocol (contract 01 "Limits", spec 01 "Config").
 */

/**
 * The limits of contract 01, frozen. `packetBytes` counts the bytes of the UTF-8 body.
 *
 * @example
 * if (records.length > limits.records) return "over-cap"; // more than 300 records
 */
export const limits = Object.freeze({
  /** Records in a packet (§2). */
  records: 300,
  /** Packet size in bytes of the UTF-8 body: 48 KB (§2). */
  packetBytes: 48_000,
  /** Distinct errors in a session (§2). */
  errors: 10,
  /** Records attached to an error, its `trail` (§5). */
  trail: 50,
  /** Packets waiting on the phone (§8). */
  queuePackets: 20,
  /** Days a waiting packet is kept on the phone (§8). */
  queueDays: 7,
  /** Storage on the phone in bytes: 200 KB (§15). */
  storageBytes: 200_000,
  /** Packets from one phone a day (§15). */
  packetsPerDay: 30,
  /** Time limit of the one request at a time, in milliseconds (§15). */
  requestMs: 5000,
  /** Caught failures before the collector switches itself off for the session (§15). */
  fuse: 3
});

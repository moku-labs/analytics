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
  /** Characters of the `state` of `session.start` and `session.end`: at most 160. */
  stateChars: 160,
  /** Hex characters of `from.commit`: 7, then `-dirty` for a build from a changed tree. */
  commitHex: 7,
  /** Packet size in bytes of the UTF-8 body: 48 KB (§2). */
  packetBytes: 48_000,
  /** Distinct errors in a session (§2). */
  errors: 10,
  /**
   * The error context: the game state sent with the first occurrence of an error. `bytes` to
   * `uiDepth` are the phone's defaults, which a game may change (`Config.context`); `maxBytes` and
   * `maxNodes` are the ceilings the phone clamps to and the server drops above; `exclude` is the
   * most paths of `schema.context.exclude`; `flowBytes` bounds the `flow` part.
   */
  context: Object.freeze({
    /** Bytes of the whole context, UTF-8 of its JSON. */
    bytes: 24_000,
    /** Values the trimming walk visits; past them the rest is cut. */
    nodes: 4000,
    /** Characters of a string; a longer one is cut to 199 and `…`. */
    text: 200,
    /** Levels of nesting; a deeper object or array is cut. */
    depth: 10,
    /** Journal entries of the `inputs` part. */
    inputs: 10,
    /** Log entries of the `logs` part. */
    logs: 30,
    /** Levels of the ui tree of the `screen` part. */
    uiDepth: 4,
    /** Paths of `schema.context.exclude`. */
    exclude: 50,
    /** Bytes of the `flow` part. */
    flowBytes: 2000,
    /** The most bytes a game's config may reach, and over which the server drops a context. */
    maxBytes: 40_000,
    /** The most nodes a game's config may reach, and over which the server drops a context. */
    maxNodes: 10_000
  }),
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
  fuse: 3,
  /** Keys of `droppedBy` in a packet; a field with more is left out (N49). */
  lossKeys: 32,
  /** The largest count of one reason of `droppedBy`; a larger one is cut down to it (N50). */
  lossCount: 1_000_000
});

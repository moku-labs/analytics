/**
 * @file `players.history` of the read API: one player's `session.*`, `purchase.*`, `economy.*`,
 * `error.*`, `progress.*` and `game.*` records over the days still held, newest first, whatever
 * their severity. A row is one stored record with the columns of its packet, its build and commit
 * (`buildOf`), the time of the record (`timeOf`, as `records.search`), its place in the stored packet
 * and its issue id (`issuesOf`); no row holds a player id. The packets come from the
 * players module, injected from `api-root.ts`.
 */
import { none } from "../suppress";
import type { HeldPacket, PlayersModule, ReadResult } from "../types";
import { ok, type ReadScope, refused } from "./guard";
import { buildOf, issuesOf, timeOf } from "./records";
import type { HistoryInput, HistoryKind, HistoryPage, HistoryRow } from "./types";

/**
 * The kinds of record `players.history` returns, each the text of a record name before its first
 * `.`: five framework families and `game`, the prefix of the schema's free events; all of them
 * when an input names none.
 *
 * @example
 * const kinds = input.kinds ?? historyKinds; // ["session", "purchase", "economy", "error", "progress", "game"]
 */
export const historyKinds: readonly HistoryKind[] = Object.freeze([
  "session",
  "purchase",
  "economy",
  "error",
  "progress",
  "game"
]);

/**
 * The kind of a record name: its text before the first `.` when that is a history kind.
 *
 * @param name - The record name.
 * @returns The kind, or `undefined` for a name of another prefix or with no `.`.
 * @example
 * kindOf("purchase.done"); // "purchase"
 * kindOf("game.album.packOpened"); // "game"
 * kindOf("perf.summary"); // undefined
 */
export function kindOf(name: string): HistoryKind | undefined {
  const dot = name.indexOf(".");
  if (dot === -1) return;
  const family = name.slice(0, dot);
  return historyKinds.find(kind => kind === family);
}

/**
 * The rows of held packets: for each packet in the order given, its records of the kinds asked,
 * the last stored first (a packet's records are stored as they happened), each with the columns of
 * its packet, its time, its place in the stored packet (`index`) and its issue (`issuesOf` over the
 * packet's `links`; `null` without them).
 *
 * @param packets - The held packets, newest first.
 * @param kinds - The kinds to keep.
 * @returns The rows.
 * @example
 * historyRows(trail.packets, ["purchase"]); // [{ kind: "purchase", packet: "p-7f3a", record: { name: "purchase.done", … }, … }]
 */
export function historyRows(
  packets: readonly HeldPacket[],
  kinds: readonly HistoryKind[]
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const held of packets) {
    const { day, version, platform, os, device, ramGb, session } = held;
    const issues = issuesOf(held.packet, held.links);
    // Its records of the kinds asked, the last stored first; `index` stays the stored place.
    for (const [index, record] of [...held.packet.records.entries()].toReversed()) {
      const kind = kindOf(record.name);
      const isWanted = kind !== undefined && kinds.includes(kind);
      if (!isWanted) continue;
      rows.push({
        kind,
        day,
        version,
        platform,
        os,
        device,
        ramGb,
        session,
        packet: held.packet.packet,
        ...buildOf(held.packet),
        ...timeOf(held.packet, record),
        index,
        issue: issues[index] ?? none,
        record
      });
    }
  }
  return rows;
}

/**
 * `players.history`: one page of a player's history. `404` for an id with no `players` row or a
 * `forget` row, `400` for a cursor that is not an id (the guard refuses it first; this covers a
 * caller that is not the guard). `kinds` filters the rows only: the walk, `more` and the cursor
 * are the same whatever it names.
 *
 * @param players - The players module.
 * @param input - The project, the exact id, the cursor and the kinds.
 * @param scope - The game database.
 * @returns The page.
 * @example
 * await historyOf(players, { project: "mm7k2", player: "Qm3x0c1bq7yJfT2aV9dKzA" }, scope); // { ok: true, value: { rows: [ … ], more: false, range: { from: "2026-12-03", to: "2026-12-05" } } }
 */
export async function historyOf(
  players: PlayersModule,
  input: HistoryInput,
  scope: ReadScope
): Promise<ReadResult<HistoryPage>> {
  const part = await players.history(scope.database, input.player, input.cursor);
  if (part === "bad-cursor") return refused(400, "bad-input");
  if (part === undefined) return refused(404, "not-found");
  const rows = historyRows(part.packets, input.kinds ?? historyKinds);
  const page = { rows, more: part.more, range: part.range };
  return ok(part.cursor === undefined ? page : { ...page, cursor: part.cursor });
}

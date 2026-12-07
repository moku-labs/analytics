/**
 * @file game plugin — which records outlast the others: shared by `records`, which drops the
 * ordinary ones from a full buffer, and by `transport`, which cuts the ordinary ones first.
 */
import type { PacketRecord } from "../../protocol";

/**
 * Whether a record survives a full buffer: errors and session records do.
 *
 * @param record - The record.
 * @returns Whether it is kept before ordinary records.
 */
export function isLasting(record: PacketRecord): boolean {
  return record.name.startsWith("error.") || record.name.startsWith("session.");
}

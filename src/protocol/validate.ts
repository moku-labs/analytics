/**
 * @file The envelope check and the one-pass check of a packet against a schema.
 */
import type { CheckResult, Packet, Schema, Switches } from "./types";

/**
 * The default schema switches of contract 01: quarantine an unknown name, drop an unknown field,
 * quarantine a wrong type.
 *
 * @example
 * checkPacket(JSON.parse(body), schema, { ...defaultSwitches, unknownName: "drop-field" });
 */
export const defaultSwitches: Switches = Object.freeze({
  unknownName: "quarantine",
  unknownField: "drop-field",
  wrongType: "quarantine"
});

/**
 * Shape check of the envelope only: the type of every field of contract 01, `records` an array, a
 * `player.id` of 22 base64url characters, a `from.region` of two capital letters or `""`, and every
 * envelope string at most 64 characters of `[A-Za-z0-9 ._+/()-]`.
 *
 * @param _value - The parsed request body.
 * @throws {Error} Always, until build stage 1.
 * @example
 * isPacket({ packet: "p-1" }); // false
 */
export function isPacket(_value: unknown): _value is Packet {
  throw new Error("not implemented");
}

/**
 * Checks a packet against a schema in one pass and, when it is clean, computes its cells.
 *
 * @param _value - The parsed request body.
 * @param _schema - The schema the packet names, or `undefined` when the project does not know it.
 * @param _switches - The project's three schema switches.
 * @throws {Error} Always, until build stage 1.
 * @example
 * checkPacket(JSON.parse(body), schema, defaultSwitches);
 */
export function checkPacket(
  _value: unknown,
  _schema: Schema | undefined,
  _switches: Switches
): CheckResult {
  throw new Error("not implemented");
}

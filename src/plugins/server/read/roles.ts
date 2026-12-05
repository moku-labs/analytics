/**
 * @file The role table of the read API (contract 03 "Actor, roles, audit", as changed by 08 and
 * 09). A call the role may not make answers `403` `forbidden` and is itself audited.
 */
import type { Role } from "../types";

/**
 * A method of the read API, by its group and name, as the audit log names it.
 *
 * @example
 * const method: ReadMethod = "records.search";
 */
export type ReadMethod =
  | "projects.list"
  | "projects.get"
  | "projects.setControl"
  | "projects.setBudget"
  | "projects.setRetention"
  | "projects.rotateKey"
  | "projects.retireKey"
  | "projects.registerSchema"
  | "metrics.query"
  | "sessions.health"
  | "quality.summary"
  | "quality.quarantine"
  | "issues.list"
  | "issues.get"
  | "issues.setStatus"
  | "records.search"
  | "records.session"
  | "players.unique"
  | "players.get"
  | "players.export"
  | "players.delete"
  | "audit.list";

const everyone: readonly Role[] = Object.freeze(["admin", "dev", "read"]);
const makers: readonly Role[] = Object.freeze(["admin", "dev"]);
const admins: readonly Role[] = Object.freeze(["admin"]);

/**
 * The roles each read method allows.
 *
 * @example
 * roleTable["records.search"].includes("read"); // false
 */
export const roleTable: Readonly<Record<ReadMethod, readonly Role[]>> = Object.freeze({
  "projects.list": everyone,
  "projects.get": everyone,
  "projects.setControl": makers,
  "projects.setBudget": admins,
  "projects.setRetention": admins,
  "projects.rotateKey": admins,
  "projects.retireKey": admins,
  "projects.registerSchema": admins,
  "metrics.query": everyone,
  "sessions.health": everyone,
  "quality.summary": everyone,
  "quality.quarantine": makers,
  "issues.list": everyone,
  "issues.get": everyone,
  "issues.setStatus": makers,
  "records.search": makers,
  "records.session": makers,
  "players.unique": everyone,
  "players.get": makers,
  "players.export": admins,
  "players.delete": admins,
  "audit.list": admins
});

/**
 * Whether a role may call a method. `"none"` may call nothing.
 *
 * @param _role - The actor's role.
 * @param _method - The method.
 * @throws {Error} Always, until build stage 4.
 * @example
 * mayCall("dev", "players.delete"); // false
 */
export function mayCall(_role: Role | "none", _method: ReadMethod): boolean {
  throw new Error("not implemented");
}

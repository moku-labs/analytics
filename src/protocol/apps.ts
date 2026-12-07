/**
 * @file The app identifiers of a project: the bundle ids (Apple) and package names (Google) a
 * receipt check accepts. Set on the server when a game is created; the game never sends them.
 */

/**
 * The longest app identifier this package accepts, in characters. This package's own guard, not a
 * store limit: no official Apple page gives a length, and 155 holds every bundle id and package
 * name seen in practice.
 *
 * @example
 * isAppId("a".repeat(appIdChars)); // true; one character more is false
 */
export const appIdChars = 155;

/**
 * The most app identifiers a project holds: a release and a debug pair, and room for a second
 * pair. It also bounds the calls of one Google check, one per identifier.
 *
 * @example
 * appsOf(["a", "b", "c", "d", "e"]).length; // 4, the first four kept
 */
export const appsMax = 4;

/** The alphabet of an app identifier: letters, digits, `.`, `_` and `-`. */
const appIdPattern = /^[\w.-]+$/;

/**
 * Whether a value is an app identifier: a text of 1 to `appIdChars` characters of
 * `A-Z a-z 0-9 . _ -`. Anything that is not a text is not one; it never throws.
 *
 * @param text - The value.
 * @returns Whether it is an app identifier.
 * @example
 * isAppId("studio.kitto.memorymissing.debug"); // true
 * isAppId("studio kitto"); // false: a space
 */
export function isAppId(text: unknown): text is string {
  return (
    typeof text === "string" &&
    text.length > 0 &&
    text.length <= appIdChars &&
    appIdPattern.test(text)
  );
}

/**
 * The app identifiers of a stored value, in their order: a value that is not an array reads `[]`,
 * entries that are not identifiers and repeats are dropped, and the first `appsMax` are kept.
 *
 * @param value - The parsed `projects.apps` column.
 * @returns The identifiers, at most `appsMax`.
 * @example
 * appsOf(["studio.kitto.memorymissing", 1, " a", "studio.kitto.memorymissing"]); // ["studio.kitto.memorymissing"]
 */
export function appsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const apps: string[] = [];
  for (const entry of value) {
    if (apps.length === appsMax) break;
    if (isAppId(entry) && !apps.includes(entry)) apps.push(entry);
  }
  return apps;
}

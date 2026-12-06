import { describe, expect, it } from "vitest";
import { appIdChars, appsMax, appsOf, isAppId } from "../../apps";

describe("isAppId", () => {
  // Catches an identifier rule that lets a space, a slash or an empty text through (a Google path
  // part, a CLI argument), or one that refuses the release and debug ids of a real game.
  it("takes the ids of a game and refuses a space, a slash and an empty text", () => {
    expect(isAppId("studio.kitto.memorymissing")).toBe(true);
    expect(isAppId("studio.kitto.memorymissing.debug")).toBe(true);
    expect(isAppId("com.example.my_game-2")).toBe(true);
    expect(isAppId("")).toBe(false);
    expect(isAppId("studio kitto")).toBe(false);
    expect(isAppId("studio/kitto")).toBe(false);
    expect(isAppId("studio.kitto\n")).toBe(false);
  });

  // Catches a length bound that is off by one either way.
  it("takes exactly appIdChars characters and refuses one more", () => {
    expect(isAppId("a".repeat(appIdChars))).toBe(true);
    expect(isAppId("a".repeat(appIdChars + 1))).toBe(false);
  });
});

describe("appsOf", () => {
  // Catches a stored value that is not a list breaking the lookup, and an entry that is not an
  // identifier reaching a store call.
  it.each([
    ["null", JSON.parse("null")],
    ["a text", "x"],
    ["an object", { 0: "studio.kitto.memorymissing" }],
    ["a number and a text with a space", [1, " a"]]
  ])("reads %s as []", (_name, value) => {
    expect(appsOf(value)).toEqual([]);
  });

  // Catches an order that is not kept (the release id is asked first), repeats asked twice, and a
  // hand-written row of many ids asking Google more than appsMax times.
  it("keeps the order, drops repeats and bad entries, and keeps the first appsMax", () => {
    const ids = ["r.one", "d.one", "r.one", 7, "bad id", "r.two", "d.two", "r.three", "d.three"];
    expect(appsOf(ids)).toEqual(["r.one", "d.one", "r.two", "d.two"]);
    expect(appsOf(ids)).toHaveLength(appsMax);
    expect(appsOf(Array.from({ length: 20 }, (_, index) => `app.${index}`))).toHaveLength(appsMax);
  });
});

// Issues from raw fingerprints whose stored frames are not what ingest writes (stage 5): the hourly
// run never throws on them and still makes an issue for each.
import { describe, expect, it } from "vitest";
import { errorRecord } from "./errors-kit";
import { at, bench, packet, record, rows, send } from "./harness";

describe("issues from damaged frames", () => {
  // Catches an hourly run that stops, and leaves every later error of the game without an issue,
  // because one `issue_raw.frames` holds text that is not a list of strings: JSON that does not
  // parse, JSON that is not an array, strings mixed with numbers, and a stack with no position.
  it("issues: a raw fingerprint whose frames are not a list of lines gets an issue with the line it has", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const frames = ["f (https://g.test/a.js:1:1)"];
    await send(test, {
      ...packet("p-1"),
      records: [
        record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
        errorRecord("TypeError", "broken", frames),
        errorRecord("TypeError", "object", frames),
        errorRecord("TypeError", "mixed", frames),
        errorRecord("TypeError", "bare", frames)
      ]
    });
    // The first run writes the raw fingerprints and their issues in one go; reset them to "no
    // issue yet" with damaged frames, and let a later packet start the next run, which resolves
    // every raw fingerprint that has no issue.
    await test.app.analytics.rollup.hourly(test.env);
    await test.game.batch([
      test.game.prepare("UPDATE issue_raw SET issue = NULL"),
      test.game.prepare("DELETE FROM issue_days"),
      test.game.prepare("DELETE FROM issues")
    ]);
    const damage = async (message: string, text: string) => {
      await test.game
        .prepare("UPDATE issue_raw SET frames = ?1 WHERE message = ?2")
        .bind(text, message)
        .run();
    };
    await damage("broken", "not json {");
    await damage("object", '{"frames":1}');
    await damage("mixed", '[7, "    at g (https://g.test/c.js:3:4)"]');
    await damage("bare", '["TypeError: bare"]');

    await send(test, packet("p-2"));
    const report = await test.app.analytics.rollup.hourly(test.env);
    expect(report.games[0]?.note).toBe("");
    const issues = await rows<{ message: string; frame: string; mapped: number }>(
      test.game,
      "SELECT message, frame, mapped FROM issues ORDER BY message"
    );
    expect(issues).toEqual([
      { message: "bare", frame: "TypeError: bare", mapped: 0 },
      { message: "broken", frame: "", mapped: 0 },
      { message: "mixed", frame: "    at g (https://g.test/c.js:3:4)", mapped: 0 },
      { message: "object", frame: "", mapped: 0 }
    ]);
    const unattached = await rows(test.game, "SELECT raw FROM issue_raw WHERE issue IS NULL");
    expect(unattached).toEqual([]);
  }, 20_000);
});

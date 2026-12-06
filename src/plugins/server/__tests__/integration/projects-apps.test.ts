// The `apps` column of a project row: how the projects module reads it and what `projects.get`
// shows of it.
import { describe, expect, it } from "vitest";
import { apps, type Bench, bench, project } from "./harness";

const reader = { id: "reader@example.com", role: "read" } as const;

/** The `apps` of `projects.get` read by a fresh app (no cached row). */
async function appsShown(test: Bench): Promise<unknown> {
  const app = test.newApp();
  const answer = await app.analytics.read.projects.get(test.env, reader, { project });
  return answer.ok ? answer.value.apps : answer;
}

/** Writes the project row again with every column but `apps`, as a writer before it would. */
async function withoutApps(test: Bench): Promise<void> {
  const stored = await test.shared.prepare("SELECT * FROM projects").all<Record<string, unknown>>();
  const [row] = stored.results;
  const columns = Object.keys(row ?? {}).filter(column => column !== "apps");
  await test.shared.prepare("DELETE FROM projects").run();
  await test.shared
    .prepare(
      `INSERT INTO projects (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
    )
    .bind(...columns.map(column => row?.[column]))
    .run();
}

describe("projects: the apps of a row", () => {
  // Catches a column that is not read (every receipt `unverified`) or read out of order (the debug
  // id asked first), and a view that hides the ids from a role that may read the project.
  it("a row with apps parses to the list in its order and projects.get shows it to a reader", async () => {
    const test = await bench();
    expect(await appsShown(test)).toEqual(apps);
  });

  // Catches a row written without the column that breaks the lookup and with it every packet.
  it("a row written without the apps column reads []", async () => {
    const test = await bench();
    await withoutApps(test);
    expect(await appsShown(test)).toEqual([]);
  });

  // Catches a hand-edited value that breaks the lookup, or whose junk entries reach a store.
  it.each([
    ["null", "null"],
    ["a text", '"x"'],
    ["entries that are not ids", '[1, " a"]'],
    ["a text that is not JSON", "{not json"]
  ])("a row whose apps is %s reads []", async (_name, stored) => {
    const test = await bench();
    await test.shared.prepare("UPDATE projects SET apps = ?").bind(stored).run();
    expect(await appsShown(test)).toEqual([]);
  });
});

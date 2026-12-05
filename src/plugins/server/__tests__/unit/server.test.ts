import { describe, it } from "vitest";

// Placeholders of the skeleton. The unit tests of spec 02 "Testing Strategy" come with the build
// stage of each module; stage 2's budget and time checks live in `__tests__/integration/`.
describe("server plugin modules", () => {
  it.todo("read/roles: every row of the role table, both ways (stage 4)");
  it.todo("read/suppress: 4 sessions hidden, 5 shown (stage 4)");
  it.todo(
    "sourcemaps/lookup: a frame at a block boundary, before the first mapping, after the last (stage 5)"
  );
  it.todo("issues: two raw fingerprints that map to the same frames become one issue (stage 5)");
  it.todo("receipts: each of the four verdicts with fake verifiers (stage 7)");
});

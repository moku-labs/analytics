import { describe, it } from "vitest";

// Stage 3 modules are tested in their own files (guard, records, identity, sessions, errors, perf,
// transport, support, seams). What stays here waits for build stage 7.
describe("game plugin modules of stage 7", () => {
  it.todo("clock: a wrong nonce or signature is no sample");
  it.todo("receipts: exactly one event per call for each verdict");
});

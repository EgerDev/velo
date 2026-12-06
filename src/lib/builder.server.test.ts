import assert from "node:assert/strict";
import { test } from "node:test";
import { builderAttemptPlan } from "./builder.server.ts";

test("builder tries innertube only for muxed 18 and 22", () => {
  assert.deepEqual(builderAttemptPlan(18), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(22), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(137), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(96), ["ytdlp"]);
});

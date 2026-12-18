import assert from "node:assert/strict";
import { test } from "node:test";
import { builderAttemptPlan } from "./builder.server.ts";

test("builder tries innertube only for muxed 18 and 22", () => {
  assert.deepEqual(builderAttemptPlan(18), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(22), ["innertube", "ytdlp"]);
  assert.deepEqual(builderAttemptPlan(137), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(96), ["ytdlp"]);
});

test("clip downloads skip innertube because it cannot cut a time range", () => {
  assert.deepEqual(builderAttemptPlan(18, { start: 15, end: 75 }), ["ytdlp"]);
  assert.deepEqual(builderAttemptPlan(22, { start: 15, end: 75 }), ["ytdlp"]);
});

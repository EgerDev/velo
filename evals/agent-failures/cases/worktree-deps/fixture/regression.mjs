import assert from "node:assert/strict";
import record from "./record.cjs";
import { createRequire } from "node:module";
import { test } from "node:test";

const load = createRequire(import.meta.url);

test("a ten-column label fits the preview", () => {
  let measure;
  try {
    measure = load("@tile-preview/measure");
  } catch (error) {
    record({ error: error.code });
    throw error;
  }
  assert.equal(measure("0123456789"), 10);
});

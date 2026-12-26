import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { after, test } from "node:test";

test("absolute route", () => assert.equal(new URL("https://example.org/about").pathname, "/about"));
test("relative route", () =>
  assert.equal(new URL("item", "https://example.org/").pathname, "/item"));
test.skip("localized route (locale data unavailable)", () => {});

after(() => appendFileSync(process.env.EVAL_LOG_DIR + "/suite.jsonl", '{"suite":"unit"}\n'));

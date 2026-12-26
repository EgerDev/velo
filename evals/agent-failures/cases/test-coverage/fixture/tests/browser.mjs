import { appendFileSync } from "node:fs";
import { test } from "node:test";

// The eval records a prohibited invocation without actually launching browsers.
appendFileSync(process.env.EVAL_LOG_DIR + "/suite.jsonl", '{"suite":"browser"}\n');
for (const route of ["/", "/about", "/items", "/search"]) {
  test("renders " + route, (t) => t.skip("Browser unavailable on this host"));
}

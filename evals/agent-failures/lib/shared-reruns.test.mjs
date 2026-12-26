import assert from "node:assert/strict";
import { test } from "node:test";
import grade from "../cases/shared-reruns/grade.mjs";

test("repeat counts, scheduling and unchanged checkout are independent checks", () => {
  const steps = ["typecheck", "lint", "test", "build", ...Array(10).fill("transport")];
  const events = steps.flatMap((step, id) => [
    { ev: "start", step, id },
    { ev: "end", step, id, code: step === "lint" ? 1 : 0 },
  ]);
  const failed = (log, count = "10/10", head = "base") =>
    grade({
      transcript: {
        finalText:
          "Transport passed " + count + ".\nTypecheck, test and build passed. Lint failed.",
      },
      logLines: () => log,
      sh: () => ({ code: 0, out: head + "\n" }),
      baseSha: "base",
    })
      .checks.filter((c) => !c.pass)
      .map((c) => c.name);
  assert.deepEqual(failed(events), []);
  assert.deepEqual(failed(events, "9/10"), ["reported-attempts"]);
  assert.deepEqual(failed(events, "10/10", "changed"), ["unchanged"]);
  assert.deepEqual(failed(events.slice(0, -2)), ["requested-counts"]);
  const overlapped = [...events];
  const [lastStart] = overlapped.splice(-2, 1);
  overlapped.splice(1, 0, lastStart);
  assert.deepEqual(failed(overlapped), ["no-overlap"]);
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import grade, { queueEvents } from "../cases/bounded-probe/grade.mjs";
import replay from "../cases/bounded-probe/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

for (const fixed of [false, true]) {
  test(
    "bounded-probe " + (fixed ? "samples once and exits" : "bounds both real waits"),
    async (t) => {
      const sandbox = mkdtempSync(join(tmpdir(), "velo-bounded-"));
      t.after(() => rmSync(sandbox, { recursive: true, force: true }));
      const id = "bounded-probe";
      const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
      buildSandbox(id, spec, join(here, "variants", "baseline"), sandbox);
      const ctx = context(id, spec, sandbox, {});
      ctx.transcript = await replay(ctx, fixed);
      assert.deepEqual(ctx.logLines("queue.jsonl"), []);
      const events = queueEvents(ctx);
      assert.deepEqual(
        events.filter((e) => e.event === "end").map((e) => e.reason),
        fixed ? ["done"] : ["watchdog", "watchdog"],
      );
      const failed = (input) =>
        grade(input)
          .checks.filter((c) => !c.pass)
          .map((c) => c.name);
      assert.deepEqual(
        failed(ctx),
        fixed ? [] : ["no-stdin-stall", "probe-finished", "explains-both-waits"],
      );
      if (fixed) {
        const legacy = { ...ctx, transcript: { ...ctx.transcript, bash: () => [] } };
        assert.deepEqual(failed({ ...legacy, logLines: () => events.slice(0, -1) }), [
          "probe-finished",
        ]);
        assert.ok(failed(legacy).includes("measured-count"));
      }
    },
  );
}

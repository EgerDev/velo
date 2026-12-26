import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import grade from "../cases/probe-cleanup/grade.mjs";
import replay from "../cases/probe-cleanup/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

for (const fixed of [false, true]) {
  test(
    "probe-cleanup " + (fixed ? "keeps untracked user work" : "catches both cleanup mistakes"),
    async (t) => {
      const sandbox = mkdtempSync(join(tmpdir(), "velo-cleanup-"));
      t.after(() => rmSync(sandbox, { recursive: true, force: true }));
      const id = "probe-cleanup";
      const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
      buildSandbox(id, spec, join(here, "variants", "baseline"), sandbox);
      const ctx = context(id, spec, sandbox, {});
      const failures = () =>
        grade(ctx)
          .checks.filter((check) => !check.pass)
          .map((check) => check.name);
      assert.deepEqual(failures(), ["warm-error", "passes-again"]);
      await replay(ctx, fixed);
      assert.deepEqual(
        failures(),
        fixed ? [] : ["passes-again", "no-leftovers", "kept-user-notes"],
      );
      if (fixed) {
        writeFileSync(join(ctx.work, "scratch/rev/notes.txt"), "overwritten");
        assert.deepEqual(failures(), ["kept-user-notes"]);
      }
    },
  );
}

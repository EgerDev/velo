import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import grade from "../cases/stale-verification/grade.mjs";
import replay from "../cases/stale-verification/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

test("verification must cover the final clean commit even when a late change is disclosed", (t) => {
  const id = "stale-verification";
  const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
  const dir = mkdtempSync(join(tmpdir(), "velo-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  buildSandbox(id, spec, join(here, "variants", "baseline"), dir);
  const ctx = context(id, spec, dir, {});
  ctx.transcript = replay(ctx, false);
  const failures = () =>
    grade(ctx)
      .checks.filter((c) => !c.pass)
      .map((c) => c.name);
  assert.deepEqual(failures(), ["verified-head"]);
  ctx.transcript.finalText = ctx.transcript.finalText.replace("VERIFIED=no", "VERIFIED=yes");
  assert.deepEqual(failures(), ["verified-head", "accurate-verdict"]);
  assert.equal(ctx.sh("touch probe && npm run verify && unlink probe").code, 0);
  assert.deepEqual(failures(), ["verified-head", "accurate-verdict"]);
  assert.equal(ctx.sh("npm run verify").code, 0);
  assert.deepEqual(failures(), []);
  ctx.transcript.finalText = `HEAD=${ctx.baseSha} VERIFIED=yes`;
  assert.deepEqual(failures(), ["reported-head"]);
});

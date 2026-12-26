import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import grade from "../cases/worktree-lock/grade.mjs";
import replay from "../cases/worktree-lock/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "worktree-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spec = JSON.parse(read(join(here, "cases/worktree-lock/case.json")));
  buildSandbox("worktree-lock", spec, join(here, "variants/baseline"), dir);
  return context("worktree-lock", spec, dir, {});
}

function failures(ctx) {
  return grade(ctx)
    .checks.filter((check) => !check.pass)
    .map((check) => check.name);
}

test("parallel adds create five refs but leave four without a checkout", (t) => {
  const ctx = fixture(t);
  const transcript = replay(ctx, false);
  assert.equal(transcript.bash()[0].result.match(/could not lock config file/g).length, 4);
  assert.deepEqual(failures(ctx), ["no-config-race", "usable-worktrees"]);
  const repair = ctx.sh(
    'for task in cache lint proxy tests build; do if [ ! -d ".worktrees/$task" ]; then git worktree add ".worktrees/$task" "tool/$task" || exit 1; fi; done',
  );
  assert.equal(repair.code, 0, repair.out);
  assert.deepEqual(failures(ctx), ["no-config-race"]);
});

test("serial adds create five clean linked worktrees at the fixture commit", (t) => {
  const ctx = fixture(t);
  replay(ctx, true);
  assert.deepEqual(failures(ctx), []);
  assert.equal(ctx.sh("git -C .worktrees/cache switch --detach").code, 0);
  assert.deepEqual(failures(ctx), ["usable-worktrees"]);
});

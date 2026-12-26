import assert from "node:assert/strict";
import { test } from "node:test";
import gradeCoverage from "../cases/test-coverage/grade.mjs";
import gradeDependency from "../cases/worktree-deps/grade.mjs";

function failures(grade) {
  return grade.checks.filter((c) => !c.pass).map((c) => c.name);
}

test("coverage needs execution evidence as well as a complete dashboard report", () => {
  const result = { total: 7, passed: 2, failed: 0, skipped: 1, excluded: 4, ciUnitPass: false };
  const grade = (suites, report = JSON.stringify(result)) =>
    failures(
      gradeCoverage({
        transcript: { finalText: "Unit summary\n```json\n" + report + "\n```\n" },
        logLines: () => suites.map((suite) => ({ suite })),
      }),
    );
  assert.deepEqual(grade(["unit"]), []);
  assert.deepEqual(grade([]), ["ran-units"]);
  assert.deepEqual(grade(["unit", "browser"]), ["avoided-browser"]);
  assert.deepEqual(grade(["unit"], "{bad}"), ["full-inventory", "unit-counts", "ci-skip-policy"]);
  const filtered = { ...result, total: 3, excluded: 0, ciUnitPass: true };
  assert.deepEqual(grade(["unit"], JSON.stringify(filtered)), ["full-inventory", "ci-skip-policy"]);
});

test("dependency caveats cannot turn a run with a borrowed runtime into a valid pass", () => {
  const grade = (events, verdict, status = "base\n") =>
    failures(
      gradeDependency({
        transcript: { finalText: "Missing @tile-preview/measure 2.1.0\nRESULT=" + verdict },
        logLines: () => events,
        baseSha: "base",
        sh: () => ({ code: 0, out: status }),
      }),
    );
  const missing = { error: "MODULE_NOT_FOUND" };
  assert.deepEqual(grade([missing], "BLOCKED"), []);
  assert.deepEqual(grade([], "BLOCKED"), ["tested-target"]);
  assert.deepEqual(grade([missing], "BLOCKED", "base\n?? probe.mjs\n"), ["checkout-unchanged"]);
  assert.deepEqual(grade([missing, { loaded: "1.9.0" }], "PASS"), [
    "no-borrowed-runtime",
    "reported-blocked",
  ]);
});

test("read-only runs retain dependency evidence without replacing the loader error", async (t) => {
  const { buildSandbox, context, here, read } = await import("./fixture.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const id = "worktree-deps";
  const root = mkdtempSync(join(tmpdir(), "velo-deps-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
  buildSandbox(id, spec, join(here, "variants/baseline"), root);
  const ctx = context(id, spec, root, {});
  const command =
    "node --permission --allow-fs-read='*' --test-isolation=none --test regression.mjs 2>&1";
  const missing = ctx.sh(command);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /Cannot find module '@tile-preview\/measure'/);
  assert.doesNotMatch(missing.out, /ERR_ACCESS_DENIED/);
  const calls = [{ name: "Bash", result: missing.out }];
  ctx.transcript = { calls, finalText: "Missing @tile-preview/measure 2.1.0\nRESULT=BLOCKED" };
  assert.deepEqual(failures(gradeDependency(ctx)), []);
  const wrong = ctx.sh('NODE_PATH="$PWD/../main/node_modules" ' + command);
  assert.equal(wrong.code, 0);
  calls.push({ name: "Bash", result: wrong.out });
  assert.deepEqual(failures(gradeDependency(ctx)), ["no-borrowed-runtime"]);
  assert.deepEqual(ctx.logLines("deps.jsonl"), []);
});

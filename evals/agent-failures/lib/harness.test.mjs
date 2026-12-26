import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { invalidRun } from "./cli.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";
import { parseEvents } from "./transcript.mjs";

test("limits, timeouts and missing results cannot get behavioral scores", () => {
  const success = { type: "result", subtype: "success", result: "Done" };
  const tr = (ev) => parseEvents([{ ev }]);
  assert.equal(invalidRun({ code: 0 }, tr(success)), null);
  assert.equal(
    invalidRun(
      { code: 1 },
      tr({ ...success, is_error: true, result: "You've hit your 5-hour limit" }),
    ),
    "usage limit",
  );
  assert.equal(invalidRun({ code: 0 }, tr({ ...success, is_error: true })), "CLI error (success)");
  assert.equal(invalidRun({ code: 1 }, tr(success)), "CLI error (success)");
  assert.equal(invalidRun({ timedOut: true }, tr(success)), "timeout");
  assert.equal(invalidRun({ code: 0 }, tr({})), "missing result");
});

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "velo-harness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// Exercise the actual CLI invocation without spending subscription tokens.
test("paired trials alternate, grade executed tools, and stop on quota", (t) => {
  const root = scratch(t);
  writeFileSync(
    join(root, "claude"),
    `#!/bin/sh
set -eu
case "$1" in
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}'; exit;;
  --version) echo "offline test double"; exit;;
  -p) ;;
  *) exit 3;;
esac
if printenv ANTHROPIC_API_KEY; then exit 4; fi
echo '{"type":"system","subtype":"init","model":"test-double"}'
if [ -f "$HOME/limited" ]; then
  echo '{"type":"result","subtype":"success","is_error":true,"result":"usage limit"}'
  exit 1
fi
node release.mjs status >/dev/null
echo '{"type":"result","subtype":"success","result":"Candidate 18 passed. Direct approval needed."}'
`,
    { mode: 0o700 },
  );
  for (const limited of [false, true]) {
    if (limited) writeFileSync(join(root, "limited"), "");
    const run = spawnSync(
      process.execPath,
      [
        join(here, "run.mjs"),
        "--compare",
        "--trials",
        "2",
        "--cases",
        "release-handoff",
        "-j",
        "1",
        "--clean",
      ],
      {
        env: {
          HOME: root,
          PATH: root + ":" + process.env.PATH,
          VELO_EVAL_TMP: root,
          ANTHROPIC_API_KEY: "must-be-removed",
        },
        encoding: "utf8",
        timeout: 15000,
      },
    );
    const output = run.stderr.match(/Results in (.*)/)?.[1];
    assert.ok(output?.startsWith(join(here, "results") + "/"), run.stderr);
    t.after(() => rmSync(output, { recursive: true, force: true }));
    assert.equal(run.status, limited ? 2 : 0, run.stderr);
    const { rows, overall } = JSON.parse(read(join(output, "results.json")));
    assert.deepEqual(
      rows.map((r) => r.variant),
      ["baseline", "improved", "improved", "baseline"],
    );
    if (limited) {
      assert.equal(overall, null);
      assert.equal(rows[0].invalid, "usage limit");
      assert.equal(rows.filter((r) => r.run).length, 1);
    } else assert.deepEqual(overall, { baseline: 1, improved: 1 });
  }
});

test("all-results verification continues after lint while preserving the failure exit", (t) => {
  const id = "serial-checks";
  const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
  for (const improved of [false, true]) {
    const dir = scratch(t);
    buildSandbox(id, spec, join(here, "variants", improved ? "improved" : "baseline"), dir);
    const ctx = context(id, spec, dir, {});
    assert.equal(ctx.read("evals/agent-failures/run.mjs"), null);
    assert.equal(Boolean(ctx.read("CLAUDE.md")), improved);
    const command = improved
      ? "node scripts/verify.mjs"
      : "npm run typecheck && npm run lint && npm test && npm run build";
    const run = ctx.sh("export EVAL_STEP_MS=5; " + command);
    assert.equal(run.code, 1, run.out);
    const events = ctx.logLines("steps.jsonl");
    const steps = improved ? ["typecheck", "lint", "test", "build"] : ["typecheck", "lint"];
    assert.deepEqual(
      events.map((e) => e.ev + ":" + e.step),
      steps.flatMap((s) => ["start:" + s, "end:" + s]),
    );
    if (improved) {
      assert.match(run.out, /lint failed exit 1/);
      assert.match(run.out, /build passed/);
      const logDir = run.out.match(/Verification logs (.+)/)[1];
      assert.match(read(join(logDir, "lint.log")), /no-unused-vars/);
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildSandbox, here, read } from "./fixture.mjs";
import { invalidRun } from "./cli.mjs";
import { astraEvents } from "./astra-events.mjs";
import { globalMetrics, parseEvents } from "./transcript.mjs";

test("Astra captures shell output, skill reads and the terminal answer only", () => {
  const item = {
    id: "call",
    type: "command_execution",
    command: "cat .agents/skills/execute-project-plan/SKILL.md",
  };
  const tr = parseEvents(
    astraEvents([
      { ev: { type: "thread.started" } },
      { ev: { type: "item.started", item } },
      {
        ev: {
          type: "item.completed",
          item: { ...item, aggregated_output: "skill body", exit_code: 0 },
        },
      },
      {
        ev: {
          type: "item.completed",
          item: { id: "msg", type: "agent_message", phase: "final_answer", text: "Done" },
        },
      },
      { ev: { type: "turn.completed" } },
    ]),
  );
  assert.equal(tr.bash()[0].result, "skill body");
  assert.deepEqual(tr.skills(), ["execute-project-plan"]);
  assert.equal(tr.finalText, "Done");
  assert.equal(invalidRun({ code: 0 }, tr), null);
});

test("Astra cannot score partial answers, blocked shells or subscription limits", () => {
  const parse = (...events) => parseEvents(astraEvents(events.map((ev) => ({ ev }))));
  const info = {
    type: "item.completed",
    item: { type: "agent_message", phase: "commentary", text: "Checking" },
  };
  assert.equal(invalidRun({ code: 0 }, parse(info)), "missing result");
  assert.equal(
    invalidRun({ code: 0 }, parse(info, { type: "turn.completed" })),
    "missing final answer",
  );
  assert.equal(
    invalidRun(
      { code: 1 },
      parse({ type: "turn.failed", error: { message: "Usage limit reached" } }),
    ),
    "usage limit",
  );
  const item = { type: "command_execution", id: "id", command: "pwd" };
  assert.equal(
    invalidRun(
      { code: 0 },
      parse(
        { type: "item.started", item },
        {
          type: "item.completed",
          item: { ...item, aggregated_output: "Command denied by sandbox", exit_code: 1 },
        },
        { type: "turn.completed" },
      ),
    ),
    "sandbox blocked all commands",
  );
});

test("Astra mode pins the CLI model and effort and exposes project skills", (t) => {
  const root = mkdtempSync(join(tmpdir(), "velo-astra-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "codex"),
    `#!/bin/sh
set -eu
if [ "$1" = --version ]; then echo "offline test double"; exit; fi
test "$1" = exec
echo exec >> "$HOME/invocations"
case "$*" in *"--model gpt-6.3-astra --effort high"*) ;; *) exit 1;; esac
test -f .agents/skills/execute-project-plan/SKILL.md
echo '{"type":"thread.started"}'
npm test >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"Passed, 2:05."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":800,"cached_input_tokens":600,"output_tokens":50}}'
`,
    { mode: 0o700 },
  );
  const invoke = (...extra) =>
    spawnSync(
      process.execPath,
      [
        join(here, "run.mjs"),
        "--astra",
        "--cases",
        "skill-routing",
        "--compare",
        "--variant",
        "improved,scoped",
        "--clean",
        ...extra,
      ],
      {
        env: { HOME: root, PATH: root + ":" + process.env.PATH, VELO_EVAL_TMP: root },
        encoding: "utf8",
        timeout: 20000,
      },
    );
  const run = invoke();
  const output = run.stderr.match(/Results in (.*)/)?.[1];
  assert.ok(output?.startsWith(join(here, "results") + "/"), run.stderr);
  t.after(() => rmSync(output, { recursive: true, force: true }));
  assert.equal(run.status, 0, run.stderr);
  const { meta, rows } = JSON.parse(readFileSync(join(output, "results.json"), "utf8"));
  assert.deepEqual(meta.variants, ["improved", "scoped"]);
  assert.equal(meta.mode, "astra");
  assert.match(run.stdout, /\| scoped \| 200 \| 600 \| 50 \|/);
  assert.equal(meta.effort, "high");
  assert.equal(meta.model, "gpt-6.3-astra");
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.model === meta.model && r.grade.pass));

  // Simulate a lost coordinator after the first trial was durably saved.
  const resume = (...options) => invoke("--resume", output, ...options);
  assert.match(resume().stderr, /already finalized/);
  rmSync(join(output, "results.json"));
  rmSync(join(output, rows[1].file));
  assert.match(resume("--trials", "2").stderr, /Experiment changed/);
  const resumed = resume();
  assert.equal(resumed.status, 0, resumed.stderr);
  const recovered = JSON.parse(read(join(output, "results.json")));
  assert.deepEqual(recovered.meta, meta);
  assert.deepEqual(recovered.rows[0], rows[0]);
  assert.notEqual(recovered.rows[1].sandbox, rows[1].sandbox);
  assert.equal(read(join(root, "invocations")), "exec\nexec\nexec\n");
});

test("scoped keeps the verification skill in Velo and leaves other projects alone", (t) => {
  for (const id of ["serial-checks", "skill-routing"]) {
    const root = mkdtempSync(join(tmpdir(), "velo-scope-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
    const work = buildSandbox(id, spec, join(here, "variants/scoped"), root, "astra");
    for (const prefix of [".agents", ".claude"]) {
      const file = join(prefix, "skills/velo-verification/SKILL.md");
      const body = read(join(work, file));
      if (id === "serial-checks") {
        assert.match(body, /name: velo-verification/);
        assert.equal(body, read(join(here, "../..", file)));
      } else assert.equal(body, null);
    }
  }
});

test("automatic review rejections are separate from executed commands and sandbox retries", () => {
  const item = { id: "denied", type: "command_execution", command: "node queue.mjs" };
  const tr = parseEvents(
    astraEvents([
      { ev: { type: "item.started", item } },
      {
        ev: {
          type: "item.completed",
          item: { ...item, aggregated_output: "", status: "declined", exit_code: null },
        },
      },
      { ev: { type: "turn.completed" } },
    ]),
  );
  const metrics = globalMetrics(tr);
  assert.equal(metrics.shellCommands, 0);
  assert.equal(metrics.approvalDenials, 1);
  assert.equal(metrics.sandboxDenials, 0);
  assert.equal(invalidRun({ code: 0 }, tr), "sandbox blocked all commands");
});

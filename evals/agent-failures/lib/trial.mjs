import path from "node:path";
import { workerData, parentPort } from "node:worker_threads";
import { buildSandbox, context } from "./fixture.mjs";
import { invalidRun } from "./cli.mjs";
import { globalMetrics } from "./transcript.mjs";

async function grade(ctx) {
  const mod = await import(path.join(ctx.caseDir, "grade.mjs"));
  const { checks } = await mod.default(ctx);
  if (!checks?.length || checks.some((c) => !c.name || typeof c.pass !== "boolean")) {
    throw new Error("Expected at least one named boolean check");
  }
  const n = checks.filter((c) => c.pass).length;
  return { pass: n === checks.length, score: n / checks.length, checks };
}

async function evaluate(row, spec, mode) {
  const ctx = context(row.case, spec, row.sandbox, row.run);
  row.grade = null;
  if (mode.startsWith("control-")) {
    const mod = await import(path.join(ctx.caseDir, "replay.mjs"));
    ctx.transcript = await mod.default(ctx, mode === "control-good");
  } else if (mode === "claude" || mode === "astra") {
    row.invalid = invalidRun(row.run, ctx.transcript);
  }
  row.metrics = globalMetrics(ctx.transcript);
  row.model = ctx.transcript.init?.model;
  if (!row.invalid) row.grade = await grade(ctx);
}

const { phase, row, spec, variant, mode } = workerData;
if (phase === "build") {
  parentPort.postMessage(buildSandbox(row.case, spec, variant, row.sandbox, mode));
} else {
  await evaluate(row, spec, mode);
  parentPort.postMessage(row);
}

#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { here, read } from "./lib/fixture.mjs";
import { runClaude, subscription } from "./lib/claude.mjs";
import { runAstra, astraModel } from "./lib/astra.mjs";
import { execFileSync } from "node:child_process";
import { pendingTrials, saveJson } from "./lib/checkpoint.mjs";
import { summarize } from "./lib/report.mjs";
import { Worker } from "node:worker_threads";

const { values: flags } = parseArgs({
  options: {
    astra: { type: "boolean" },
    compare: { type: "boolean" },
    cases: { type: "string", default: "all" },
    trials: { type: "string", default: "1" },
    concurrency: { type: "string", short: "j", default: "3" },
    variant: { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    tag: { type: "string" },
    "timeout-scale": { type: "string", default: "1" },
    replay: { type: "string" },
    "build-only": { type: "boolean" },
    clean: { type: "boolean" },
    keep: { type: "boolean" },
    resume: { type: "string" },
    regrade: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
const args = {
  ...flags,
  trials: Number(flags.trials),
  j: Number(flags.concurrency),
  timeoutScale: Number(flags["timeout-scale"]),
};
const caseDir = (id) => path.join(here, "cases", id);
const specFor = (id) => JSON.parse(fs.readFileSync(path.join(caseDir(id), "case.json"), "utf8"));

// A slow checkout or synchronous grader must not block another trial's
// stdout, watchdog or Claude timeout on the coordinator's event loop.
function dispatch(phase, row, spec, mode, variant) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./lib/trial.mjs", import.meta.url), {
      workerData: { phase, row, spec, mode, variant },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error("Trial ended without a result, exit " + code)));
  });
}

async function regrade(dir) {
  const { rows, meta } = JSON.parse(read(path.join(dir, "results.json")));
  if (meta.mode?.startsWith("control-"))
    throw new Error("Re-run controls from clean fixtures with --replay");
  meta.mode ||= rows[0]?.run.buildOnly ? "manual" : "claude";
  meta.variants ||= [meta.variant];
  for (const row of rows) {
    row.variant ||= meta.variant;
    if (!row.sandbox || !row.run) continue;
    if (!fs.existsSync(row.sandbox)) throw new Error("Missing fixture " + row.sandbox);
    delete row.invalid;
    Object.assign(row, await dispatch("grade", row, specFor(row.case), meta.mode));
    fs.writeFileSync(
      path.join(dir, row.file || row.case + "-" + row.trial + ".json"),
      JSON.stringify(row, null, 2),
    );
  }
  summarize(rows, dir, meta);
}

async function main() {
  if (args.help) {
    console.log(
      "node evals/agent-failures/run.mjs [--astra] [--cases id,id] [--compare] [--variant NAME[,NAME]] [--trials N] [-j N] [--model NAME] [--effort LEVEL] [--tag NAME] [--timeout-scale N] [--clean|--keep] [--replay bad|good | --build-only | --regrade DIR | --resume DIR]\nDefault runs Claude Code using your subscription. See README.md.",
    );
    return;
  }
  if ([args.replay, args["build-only"], args.regrade, args.resume].filter(Boolean).length > 1)
    throw new Error("Choose one run mode");
  if (args.compare && (args.replay || args.regrade || args["build-only"]))
    throw new Error("Use --compare only for paired live trials");
  if (args.regrade) return regrade(path.resolve(args.regrade));
  if (args.replay !== undefined && !["bad", "good"].includes(args.replay))
    throw new Error("Use --replay bad or good");
  if (
    ![args.trials, args.j].every((v) => Number.isSafeInteger(v) && v > 0) ||
    !Number.isFinite(args.timeoutScale) ||
    args.timeoutScale <= 0
  )
    throw new Error("Invalid trials, concurrency or timeout scale");
  const variants =
    args.variant?.split(",") ?? (args.compare ? ["baseline", "improved"] : ["baseline"]);
  if (variants.length !== (args.compare ? 2 : 1) || variants[0] === variants[1])
    throw new Error("Choose one variant, or two distinct variants with --compare");
  if (![...variants, args.tag ?? "run"].every((s) => /^[\w-]+$/.test(s)))
    throw new Error("Invalid variant or tag");
  for (const v of variants)
    if (!fs.existsSync(path.join(here, "variants", v))) throw new Error("Unknown variant " + v);
  const all = fs
    .readdirSync(path.join(here, "cases"))
    .filter((id) => fs.existsSync(path.join(caseDir(id), "case.json")))
    .sort();
  const cases = args.cases === "all" ? all : [...new Set(args.cases.split(","))];
  if (!cases.length || cases.some((c) => !all.includes(c)))
    throw new Error("Choose cases from " + all.join(", "));
  if (args.astra && (args.model || args.effort || args.replay))
    throw new Error("--astra pins gpt-6.3-astra and high effort for live runs");
  if (args.astra) {
    args.model = astraModel;
    args.effort = "high";
  }
  const mode = args.replay
    ? "control-" + args.replay
    : args["build-only"]
      ? "manual"
      : args.astra
        ? "astra"
        : "claude";
  const started = new Date().toISOString().replace(/[:.]/g, "-");
  const meta = {
    mode,
    variants,
    variant: variants.join("-vs-"),
    started,
    cases,
    trials: args.trials,
    model: args.model,
    effort: args.effort,
    node: process.version,
    timeoutScale: args.timeoutScale,
  };
  if (mode === "astra")
    meta.cli = execFileSync("codex", ["--version"], { encoding: "utf8" }).trim();
  if (mode === "claude") meta.cli = subscription();
  const dir = args.resume
    ? path.resolve(args.resume)
    : path.join(here, "results", [started, meta.variant, mode, args.tag].filter(Boolean).join("-"));
  if (!args.resume) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  console.error("Results in " + dir);
  const root = path.resolve(
    process.env.VELO_EVAL_TMP || path.join(os.tmpdir(), "velo-agent-evals"),
  );
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const rows = [];
  for (let trial = 0; trial < args.trials; trial++) {
    for (const id of cases) {
      // Reverse order each trial to reduce order effects.
      for (const variant of trial % 2 ? variants.toReversed() : variants) {
        rows.push({ case: id, trial, variant, file: variant + "-" + id + "-" + trial + ".json" });
      }
    }
  }
  // Only one worker may exercise full Velo checkouts. Other workers can
  // continue independently with lightweight local fixtures.
  const pending =
    mode === "astra" || mode === "claude" ? pendingTrials(dir, rows, meta, args.resume) : rows;
  const heavy = pending.filter((row) => {
    const { fixture } = specFor(row.case);
    return fixture.type === "velo" && fixture.node_modules !== false;
  });
  const light = pending.filter((row) => !heavy.includes(row));
  let limited = false;
  async function worker(_, index) {
    while (light.length || (index === 0 && heavy.length)) {
      const row = index === 0 && heavy.length ? heavy.shift() : light.shift();
      const id = row.case;
      const variant = path.join(here, "variants", row.variant);
      if (limited) {
        row.invalid = "skipped after usage limit";
        continue;
      }
      const sb = fs.mkdtempSync(path.join(root, id + "-"));
      row.sandbox = sb;
      row.run = {};
      try {
        const spec = specFor(id);
        row.prompt = spec.prompt;
        const work = await dispatch("build", row, spec, args.astra ? "astra" : mode, variant);
        row.ref = spec.fixture.ref;
        if (mode === "manual") {
          console.log(id + " " + work);
          fs.writeFileSync(path.join(sb, "transcript.jsonl"), "");
          continue;
        }
        if (mode === "claude" || mode === "astra") {
          const invoke = mode === "astra" ? runAstra : runClaude;
          row.run = await invoke(work, sb, spec, variant, args);
          const source = path.join(sb, "transcript.jsonl");
          if (fs.existsSync(source))
            fs.copyFileSync(
              source,
              path.join(dir, row.variant + "-" + id + "-" + row.trial + ".transcript.jsonl"),
            );
        }
        Object.assign(row, await dispatch("grade", row, spec, mode));
        if (row.invalid === "usage limit") limited = true;
      } catch (e) {
        row.invalid = "fixture or grader error";
        row.error = String(e.stack || e);
        console.error(row.error);
      } finally {
        if (mode !== "manual" && (args.clean || (args.replay && !args.keep)))
          await fs.promises.rm(sb, { recursive: true, force: true });
      }
      saveJson(path.join(dir, row.file), row);
      console.error(
        row.variant +
          " " +
          id +
          " #" +
          row.trial +
          " " +
          (row.invalid || (row.grade.pass ? "PASS" : "FAIL")),
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(args.j, rows.length) }, worker));
  if (mode === "manual") {
    fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify({ meta, rows }, null, 2));
    if (rows.some((r) => r.invalid)) process.exitCode = 2;
  } else summarize(rows, dir, meta);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 2;
});

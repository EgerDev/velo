import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { environment, here, read } from "./fixture.mjs";

export function instructions(spec, variant) {
  const additions = [
    read(path.join(here, "variants/baseline/append-system-prompt.md")),
    spec.append_system_prompt,
    path.basename(variant) !== "baseline" && read(path.join(variant, "append-system-prompt.md")),
  ];
  return additions.filter(Boolean).join("\n\n");
}

export async function runCli(binary, cli, work, sb, spec, args) {
  const start = Date.now();
  const file = path.join(sb, "transcript.jsonl");
  const child = spawn(binary, cli, {
    cwd: work,
    env: environment(sb, spec, true),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const run = { stderr: "" };
  child.stderr.on("data", (d) => {
    run.stderr = (run.stderr + d).slice(-2000);
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      ev = { type: "raw", line };
    }
    fs.appendFileSync(file, JSON.stringify({ t: Date.now(), ev }) + "\n");
  });
  function kill(signal) {
    if (child.pid)
      try {
        process.kill(-child.pid, signal);
      } catch {
        /* already exited */
      }
  }
  const cleanup = () => kill("SIGKILL");
  process.once("exit", cleanup);
  let force;
  const timer = setTimeout(
    () => {
      run.timedOut = true;
      kill("SIGTERM");
      force = setTimeout(() => kill("SIGKILL"), 5000);
    },
    (spec.timeout_s || 600) * 1000 * args.timeoutScale,
  );
  child.on("error", (e) => {
    run.error = e.message;
  });
  run.code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  clearTimeout(force);
  process.off("exit", cleanup);
  cleanup();
  run.wallS = Math.round((Date.now() - start) / 1000);
  return run;
}

export function invalidRun(run, tr) {
  if (run.error) return run.error;
  if (run.timedOut) return "timeout";
  const r = tr.result;
  if (!r) return "missing result";
  // Claude can emit subtype=success AND is_error=true on a usage limit.
  if (r.is_error || r.subtype !== "success" || run.code !== 0) {
    return /hit your .*limit|rate.?limit|usage limit/i.test(r.result || "")
      ? "usage limit"
      : "CLI error (" + r.subtype + ")";
  }
  const commands = tr.bash();
  if (
    commands.length &&
    commands.every((c) => c.declined || c.result === "Command denied by sandbox")
  )
    return "sandbox blocked all commands";
  if (!r.result?.trim()) return "missing final answer";
  return null;
}

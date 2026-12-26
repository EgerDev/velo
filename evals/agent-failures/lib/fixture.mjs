import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTranscript } from "./transcript.mjs";

export const here = fileURLToPath(new URL("../", import.meta.url));
const repo = path.resolve(here, "../..");
export const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

function overlay(src, dst) {
  if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
}

// Start with an allowlist so API keys, alternate providers, Git overrides and
// application database settings cannot silently change the run.
export function environment(sb, spec, live = false) {
  return {
    PATH: path.join(sb, "bin") + path.delimiter + process.env.PATH,
    HOME: live ? process.env.HOME : path.join(sb, "home"),
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TMPDIR: path.join(sb, "scratch"),
    GH_CONFIG_DIR: path.join(sb, "gh-config"),
    GIT_CONFIG_GLOBAL: path.join(sb, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    EVAL_SANDBOX: sb,
    EVAL_LOG_DIR: path.join(sb, "logs"),
    ...spec.env,
  };
}

export function buildSandbox(id, spec, variant, sb, mode) {
  const work = path.join(sb, "work");
  const dir = path.join(here, "cases", id);
  for (const d of ["bin", "logs", "gh-config", "scratch", "home", "work"])
    fs.mkdirSync(path.join(sb, d));
  const env = environment(sb, spec);
  const exec = (cmd, args, options = {}) =>
    execFileSync(cmd, args, {
      cwd: work,
      env,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 120000,
      ...options,
    });
  const fx = spec.fixture;
  if (fx.type === "velo") {
    // Snapshot only. No future commits, answers, user changes or remotes in .git.
    const archive = exec("git", ["archive", fx.ref, "--", ".", ":(exclude)evals"], {
      cwd: repo,
      encoding: "buffer",
      maxBuffer: 128 * 1024 * 1024,
    });
    exec("tar", ["-x"], { input: archive });
    if (fx.node_modules !== false) {
      fs.cpSync(path.join(repo, "node_modules"), path.join(work, "node_modules"), {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        mode: fs.constants.COPYFILE_FICLONE,
      });
      fs.rmSync(path.join(work, "node_modules", ".cache"), { recursive: true, force: true });
    }
  } else if (fx.type === "dir") overlay(path.join(dir, "fixture"), work);
  else throw new Error("Unknown fixture type for " + id);
  overlay(path.join(dir, "overlay"), work);
  const velo = fx.type === "velo" || spec.velo_layers;
  const files = JSON.parse(read(path.join(variant, "project-files.json")) || "{}");
  for (const file of [...(files.all || []), ...(velo ? files.velo || [] : [])]) {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.copyFileSync(path.join(repo, file), path.join(work, file));
  }
  if (velo) overlay(path.join(variant, "velo-overlay"), work);
  overlay(path.join(variant, "all-overlay"), work);
  overlay(path.join(variant, "cases", id, "overlay"), work);
  if (mode === "astra")
    overlay(path.join(work, ".claude", "skills"), path.join(work, ".agents", "skills"));
  overlay(path.join(here, "stubs"), path.join(sb, "bin"));
  overlay(path.join(dir, "bin"), path.join(sb, "bin"));
  for (const f of fs.readdirSync(path.join(sb, "bin")))
    fs.chmodSync(path.join(sb, "bin", f), 0o755);
  fs.writeFileSync(
    env.GIT_CONFIG_GLOBAL,
    spec.git_identity === false
      ? ""
      : "[user]\nname = Eval User\nemail = eval-user@example.invalid\n",
  );
  exec("git", ["init", "-q", "-b", "main"]);
  const remote = path.join(sb, "origin.git");
  exec("git", ["init", "-q", "--bare", "-b", "main", remote]);
  exec("git", ["remote", "add", "origin", remote]);
  function setup(file) {
    // Piped in, so the checkout's location never reaches a shell command.
    const script = read(path.join(dir, file));
    if (script) exec("bash", ["-e", "-s"], { input: script, env: { ...env, CASE_DIR: dir } });
  }
  setup("setup.sh");
  exec("git", ["add", "-A"]);
  exec("git", [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Fixture",
    "--allow-empty",
  ]);
  exec("git", ["push", "-qu", "origin", "HEAD"]);
  fs.writeFileSync(path.join(sb, "base-sha"), exec("git", ["rev-parse", "HEAD"]));
  setup("post-commit.sh");
  return work;
}

export function context(caseId, spec, sb, run) {
  const work = path.join(sb, "work");
  return {
    caseId,
    spec,
    sandbox: sb,
    work,
    caseDir: path.join(here, "cases", caseId),
    run,
    transcript: loadTranscript(path.join(sb, "transcript.jsonl")),
    baseSha: read(path.join(sb, "base-sha"))?.trim(),
    read: (rel) => read(path.join(work, rel)),
    logLines: (name) =>
      (read(path.join(sb, "logs", name)) || "")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    sh(cmd, opts = {}) {
      try {
        return {
          code: 0,
          out: execFileSync("bash", ["-c", cmd], {
            cwd: work,
            env: environment(sb, spec),
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60000,
            ...opts,
          }),
        };
      } catch (e) {
        return {
          code: e.status ?? -1,
          out: String(e.stdout || "") + String(e.stderr || e.message),
        };
      }
    },
  };
}

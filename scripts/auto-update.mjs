#!/usr/bin/env node
// @ts-check
/**
 * Dependency updater with rollback — `npm run update:deps`.
 *
 * The download path here is built on libraries that reverse a moving target:
 * `youtubei.js` and `bgutils-js` track the YouTube player, and the `yt-dlp`
 * Python module ships roughly monthly because YouTube keeps breaking it. Left
 * alone they go stale in weeks and extraction starts failing for reasons that
 * look like bugs in this repo. So this exists to be run unattended.
 *
 * The contract that makes it safe to run unattended is that NOTHING lands
 * unverified. Every install is followed by `typecheck` + `test` + `lint`, and
 * anything that fails is rolled back to the exact bytes of `package.json` and
 * `package-lock.json` that were on disk before the attempt. A red tree is never
 * an outcome of running this.
 *
 * Ordering is deliberate:
 *
 *   1. In-range updates land as ONE batch and verify once. These are versions
 *      the committed specs already allow, so batching is honest — and it is the
 *      difference between one verify cycle and eight. If the batch fails, it is
 *      bisected by package family so one bad release does not block the rest.
 *   2. Range bumps (`--major`) go one at a time. Each rewrites a spec, so each
 *      needs its own verdict.
 *   3. yt-dlp last, and separately: it is a Python package, its failure mode is
 *      independent, and its rollback is a pip install of the prior version.
 *
 * Planning is pure and lives in `auto-update-plan.mjs` (tested there). This file
 * is only the part that touches the network and the filesystem.
 *
 * Flags:
 *   --check        report only, exit 1 if anything is out of date (for CI)
 *   --dry-run      report what would happen, change nothing
 *   --major        also cross spec ceilings (rewrites package.json ranges)
 *   --pinned       also move exact-pinned specs (they are pinned on purpose)
 *   --only=a,b     restrict to these package names
 *   --skip-tests   verify with typecheck + lint only (faster, weaker)
 *   --skip-ytdlp   leave the Python side alone
 */
import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  bisectFailing,
  buildUpdatePlan,
  describePlan,
  lockstepGroups,
  ytdlpNeedsUpdate,
} from "./auto-update-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

const ROOT = projectRoot();
const PKG_PATH = join(ROOT, "package.json");
const LOCK_PATH = join(ROOT, "package-lock.json");
const ESLINT_CACHE_PATH = join(ROOT, "node_modules/.cache/eslint");

/** Keep captured child output bounded — a failing test run can emit megabytes. */
const MAX_CAPTURE = 64 * 1024;

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const options = {
  check: flag("check"),
  dryRun: flag("dry-run"),
  major: flag("major"),
  pinned: flag("pinned"),
  only: (value("only") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  skipTests: flag("skip-tests"),
  skipYtdlp: flag("skip-ytdlp"),
};

/**
 * Run a command to completion, capturing a bounded tail of its output.
 *
 * `spawn` rather than `exec` on purpose: `exec` buffers everything and throws
 * ENOBUFS past its 1 MB default, which would turn a *passing* test run into a
 * spurious "tests failed" and a needless rollback.
 *
 * @param {string} cmd
 * @param {string[]} argv
 * @param {{ quiet?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, code: number | null, output: string }>}
 */
function run(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let stdout = "";
    let stderr = "";
    let truncated = false;
    // Keep the interleaved `output` (echoed, human-readable) AND the streams
    // apart: a machine-readable stdout (`--json`) must never be corrupted by an
    // `npm warn`/`notice` line on stderr.
    const capture = (chunk) => {
      if (output.length >= MAX_CAPTURE) {
        truncated = true;
        return;
      }
      output += chunk.toString();
      if (!opts.quiet) process.stdout.write(chunk);
    };
    child.stdout.on("data", (chunk) => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk.toString();
      capture(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk.toString();
      capture(chunk);
    });
    child.on("error", (err) =>
      resolve({ ok: false, code: null, output: String(err), stdout: "", stderr: String(err) }),
    );
    child.on("close", (code) =>
      resolve({
        ok: code === 0,
        code,
        output: truncated ? `${output}\n…(output truncated)` : output,
        stdout,
        stderr,
      }),
    );
  });
}

// `npm run` exports npm_execpath (npm-cli.js). Running it through node sidesteps
// Windows, where `npm` is npm.cmd and spawn() without a shell cannot start it.
const npmExec = process.env.npm_execpath;
const npm = (argv, opts) =>
  npmExec
    ? run(process.execPath, [npmExec, ...argv, "--no-audit", "--no-fund"], opts)
    : run("npm", [...argv, "--no-audit", "--no-fund"], opts);

/** Quiet install that still prints npm's stderr when the command fails. */
async function npmOk(argv) {
  const result = await npm(argv, { quiet: true });
  if (!result.ok) {
    const detail = (result.stderr || result.output || "").trim();
    if (detail) console.error(detail.slice(-4000));
  }
  return result.ok;
}

// Same interpreter the app uses (src/lib/ytdlp-auth.ts pythonBin), so the
// updater upgrades the yt-dlp the server actually imports.
const PYTHON = process.env.VELO_PYTHON?.trim() || process.env.PYTHON_BIN?.trim() || "python3";

/** The bytes of package.json and package-lock.json, to restore verbatim on failure. */
function snapshot() {
  return {
    pkg: readFileSync(PKG_PATH, "utf8"),
    lock: existsSync(LOCK_PATH) ? readFileSync(LOCK_PATH, "utf8") : null,
  };
}

/**
 * Put the manifests back and reconcile node_modules to them.
 *
 * `npm install` first and not `npm ci`: ci deletes node_modules first, so a
 * network blip during a rollback would leave no tree at all. But an npm that
 * crashed mid-install leaves half-renamed directories that every later install
 * trips over (ENOTEMPTY), and only ci's clean slate clears those.
 *
 * Throws when neither works: with no known-good tree, every further attempt
 * would fail for the same unrelated reason.
 * @param {ReturnType<typeof snapshot>} snap
 */
async function restore(snap) {
  writeFileSync(PKG_PATH, snap.pkg);
  if (snap.lock !== null) writeFileSync(LOCK_PATH, snap.lock);
  if ((await npm(["install", "--silent"], { quiet: true })).ok) return;
  console.log("   rollback reinstall failed — retrying with a clean npm ci");
  if (await npmOk(["ci"])) return;
  throw new Error(
    "rollback failed — node_modules may not match package.json. Recover with: npm ci",
  );
}

/**
 * Typecheck, test and lint the tree as it stands.
 * @returns {Promise<{ ok: boolean, failed?: string, output?: string }>}
 */
async function verify() {
  // ESLint keys its cache on the config, not on the code of the plugins behind
  // it, so an upgraded plugin could pass on results from the old one.
  rmSync(ESLINT_CACHE_PATH, { recursive: true, force: true });
  const steps = [
    ["typecheck", ["run", "typecheck"]],
    ...(options.skipTests ? [] : [["test", ["run", "test"]]]),
    ["lint", ["run", "lint"]],
  ];
  for (const [label, argv] of steps) {
    process.stdout.write(`   verifying: ${label}… `);
    const result = await npm(/** @type {string[]} */ (argv), { quiet: true });
    console.log(result.ok ? "ok" : "FAILED");
    if (!result.ok) return { ok: false, failed: label, output: result.output };
  }
  return { ok: true };
}

/**
 * `npm outdated` exits non-zero precisely when there is something to report, so
 * a non-zero exit is NOT a failure here. But an unparseable stdout, an
 * `{"error":…}` payload, or an empty stdout on a failed exit means the CHECK
 * itself failed — throw so it surfaces as a non-zero run, never as an empty plan
 * that reads identically to "everything is up to date".
 */
async function readOutdated() {
  const result = await npm(["outdated", "--json"], { quiet: true });
  const text = result.stdout.trim();
  if (!text) {
    if (result.ok) return {};
    throw new Error(
      `\`npm outdated\` failed (exit ${result.code}): ${result.stderr.trim().slice(0, 500)}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`could not parse \`npm outdated --json\`: ${text.slice(0, 500)}`);
  }
  if (parsed && typeof parsed === "object" && parsed.error) {
    throw new Error(
      `\`npm outdated\` reported an error: ${JSON.stringify(parsed.error).slice(0, 500)}`,
    );
  }
  return parsed;
}

/**
 * Install a set of packages, verify, and roll back as a unit if verification
 * fails. Returns whether the change was kept.
 * @param {string} label
 * @param {() => Promise<boolean>} install  applies the change; false aborts
 * @returns {Promise<{ kept: boolean, failed?: string, output?: string }>}
 */
async function attempt(label, install) {
  const snap = snapshot();
  console.log(`\n-> ${label}`);
  if (!(await install())) {
    await restore(snap);
    return { kept: false, failed: "install" };
  }
  const verdict = await verify();
  if (verdict.ok) {
    console.log(`   kept: ${label}`);
    return { kept: true };
  }
  console.log(`   rolling back (${verdict.failed} failed)`);
  await restore(snap);
  return { kept: false, failed: verdict.failed, output: verdict.output };
}

/**
 * Rewrite one dependency spec in package.json, preserving the file's formatting
 * by editing the parsed object and re-serializing with the same 2-space indent
 * npm itself writes.
 * @param {string} block
 * @param {string} name
 * @param {string} spec
 */
function writeSpec(block, name, spec) {
  const pkg = JSON.parse(readFileSync(PKG_PATH, "utf8"));
  pkg[block][name] = spec;
  writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`);
}

/** Installed yt-dlp version, or null when the module is not importable. */
async function ytdlpInstalled() {
  const result = await run(PYTHON, ["-m", "yt_dlp", "--version"], { quiet: true });
  return result.ok ? result.output.trim().split("\n").pop()?.trim() || null : null;
}

/** Latest yt-dlp on PyPI, or null when the registry is unreachable. */
async function ytdlpLatest() {
  try {
    const res = await fetch("https://pypi.org/pypi/yt-dlp/json", {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.info?.version ?? null;
  } catch {
    return null;
  }
}

/**
 * Update the Python side. Kept apart from the npm plan: different registry,
 * different failure mode, and a rollback that is just an install of the pinned
 * prior version.
 * `pending` is what --check keys its exit code on, returned as data rather than
 * sniffed back out of the report text.
 * @returns {Promise<{ line: string, pending: boolean }>}
 */
async function updateYtdlp() {
  const installed = await ytdlpInstalled();
  if (!installed) {
    return {
      line: `yt-dlp: not importable via \`${PYTHON} -m yt_dlp\` — skipped (pip install yt-dlp)`,
      pending: false,
    };
  }
  const latest = await ytdlpLatest();
  if (!latest)
    return { line: `yt-dlp: ${installed} (PyPI unreachable — left alone)`, pending: false };
  if (!ytdlpNeedsUpdate(installed, latest)) {
    return { line: `yt-dlp: ${installed} is current`, pending: false };
  }

  console.log(`\n-> yt-dlp ${installed} -> ${latest}`);
  if (options.dryRun || options.check) {
    return { line: `yt-dlp: ${installed} -> ${latest} available`, pending: true };
  }

  // The extras pull curl_cffi (--impersonate) and yt-dlp-ejs (the nsig/sig
  // solver) in the ranges this yt-dlp declares; a bare `yt-dlp==X` leaves them
  // stale, and an out-of-range curl_cffi silently disables impersonation.
  // `--user` is refused inside a virtualenv (VELO_PYTHON may point at one).
  const venv = await run(PYTHON, ["-c", "import sys;print(sys.prefix!=sys.base_prefix)"], {
    quiet: true,
  });
  const pip = (version) => [
    "-m",
    "pip",
    "install",
    ...(venv.output.trim() === "True" ? [] : ["--user"]),
    "--upgrade",
    `yt-dlp[default,curl-cffi]==${version}`,
  ];
  // PEP 668 (Debian 12+, Ubuntu 23.04+): system pip refuses even --user without
  // this flag; with --user it still only writes ~/.local. Retried, not always
  // passed, because pip < 23.0.1 rejects the unknown option.
  const pipInstall = async (version) => {
    const first = await run(PYTHON, pip(version), { quiet: true });
    if (first.ok || !/externally-managed-environment/.test(first.output)) return first;
    return run(PYTHON, [...pip(version), "--break-system-packages"], { quiet: true });
  };
  const install = await pipInstall(latest);
  if (!install.ok) {
    return {
      line: `yt-dlp: ${installed} — pip install failed, left alone (${install.output.trim().split("\n").pop()})`,
      pending: true,
    };
  }

  // The only verification that matters is that the extractor still starts.
  const after = await ytdlpInstalled();
  if (!after) {
    console.log("   yt-dlp no longer importable — reverting");
    await pipInstall(installed);
    return {
      line: `yt-dlp: ${latest} broke \`${PYTHON} -m yt_dlp\` — reverted to ${installed}`,
      pending: true,
    };
  }
  console.log(`   kept: yt-dlp ${after}`);
  return { line: `yt-dlp: ${installed} -> ${after}`, pending: false };
}

async function main() {
  console.log(
    `Velo dependency update${options.dryRun ? " (dry run)" : ""}${options.check ? " (check only)" : ""}\n`,
  );

  const pkgJson = JSON.parse(readFileSync(PKG_PATH, "utf8"));
  const outdated = await readOutdated();
  const plan = buildUpdatePlan(pkgJson, outdated, options);

  for (const line of describePlan(plan)) console.log(`  ${line}`);

  const report = [];
  const pending = plan.inRange.length + plan.rangeBumps.length;

  // --only restricts the npm plan; apply the same restriction to the Python side
  // so `--only=vite` does not silently pip-upgrade yt-dlp against the flag.
  const ytdlpSelected = options.only.length === 0 || options.only.includes("yt-dlp");
  const doYtdlp = !options.skipYtdlp && ytdlpSelected;

  if (options.check || options.dryRun) {
    let ytdlpPending = false;
    if (doYtdlp) {
      const result = await updateYtdlp();
      console.log(`\n  ${result.line}`);
      ytdlpPending = result.pending;
    }
    // --check is for CI: "there is work to do" is the failing condition — and
    // that includes a stale yt-dlp, the most staleness-prone component.
    process.exit(options.check && (pending > 0 || ytdlpPending) ? 1 : 0);
  }

  if (plan.inRange.length > 0) {
    const names = plan.inRange.map((s) => s.name);
    /** @type {Map<string, string>} why a family was rolled back, by package */
    const held = new Map();
    const batch = await attempt(
      `in-range batch: ${names.join(", ")}`,
      async () => npmOk(["update", ...names]),
    );
    if (!batch.kept) {
      // One bad release must not hold back the rest, so narrow it down against
      // the restored tree by family (see lockstepGroups for why not singly).
      console.log("   batch failed — bisecting by package family");
      const bad = await bisectFailing(
        lockstepGroups(plan.inRange),
        batch.failed ?? "verify",
        (groups) => {
          const groupNames = groups.flat().map((s) => s.name);
          return attempt(groupNames.join(", "), async () => npmOk(["update", ...groupNames]));
        },
      );
      for (const { group, failed } of bad) {
        for (const step of group) held.set(step.name, `${failed} failed`);
      }
    }
    // Report what the lockfile says landed, not what was planned: a dependent's
    // exact pin can turn an "update" into a no-op, and a peer range can move a
    // package that was itself rolled back.
    const lock = existsSync(LOCK_PATH) ? JSON.parse(readFileSync(LOCK_PATH, "utf8")) : {};
    for (const step of plan.inRange) {
      const now = lock.packages?.[`node_modules/${step.name}`]?.version ?? step.from;
      report.push(
        now !== step.from
          ? `updated  ${step.name} ${step.from} -> ${now}${now === step.to ? "" : ` (wanted ${step.to})`}`
          : `HELD     ${step.name} ${step.from} -> ${step.to} (${held.get(step.name) ?? "no-op: pinned by a dependent"})`,
      );
    }
  }

  for (const step of plan.rangeBumps) {
    const one = await attempt(`${step.name} ${step.spec} -> ${step.nextSpec}`, async () => {
      writeSpec(step.block, step.name, /** @type {string} */ (step.nextSpec));
      return npmOk(["install"]);
    });
    report.push(
      one.kept
        ? `updated  ${step.name} ${step.from} -> ${step.to} (spec ${step.nextSpec})`
        : `HELD     ${step.name} ${step.spec} -> ${step.nextSpec} (${one.failed} failed)`,
    );
  }

  for (const step of plan.skipped) report.push(`skipped  ${step.name} (${step.reason})`);
  if (doYtdlp) report.push((await updateYtdlp()).line);

  console.log("\nsummary");
  for (const line of report) console.log(`  ${line}`);
  if (report.length === 0) console.log("  nothing to do");

  const held = report.filter((line) => line.startsWith("HELD")).length;
  if (held > 0) {
    console.log(`\n${held} update(s) held back — the tree is green and unchanged for those.`);
  }
}

main().catch((err) => {
  console.error("auto-update failed:", err);
  process.exit(1);
});

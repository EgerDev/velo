#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export class TypeScriptTestDiscoveryError extends Error {
  constructor(root) {
    super(`No TypeScript tests discovered under ${join(root, "src")}`);
    this.name = "TypeScriptTestDiscoveryError";
    this.root = root;
  }
}

export class TypeScriptTestProcessError extends Error {
  constructor(signal) {
    super(`TypeScript test process terminated by ${signal}`);
    this.name = "TypeScriptTestProcessError";
    this.signal = signal;
  }
}

/**
 * A test file containing this text gets a process of its own. Use it for a file
 * that changes process-wide state it cannot undo, or that waits on the wall
 * clock long enough to be worth overlapping with the rest.
 */
export const OWN_PROCESS_MARKER = "test-isolation: process";

const SHARED_PROCESS_GUARD = new URL("./shared-test-guard.mjs", import.meta.url).href;

async function collectTests(directory, root, collected) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectTests(path, root, collected);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      collected.push(relative(root, path).split(sep).join("/"));
    }
  }
}

export async function discoverTypeScriptTests(root = process.cwd()) {
  const collected = [];
  await collectTests(join(root, "src"), root, collected);
  return collected.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Splits `files` into those that can share one process and those that need
 * their own. Files using the PGLite test database always get their own: it is
 * one instance per process, so two files sharing a process would wipe each
 * other's tables. A file that cannot be read goes to its own process, where
 * Node reports it.
 */
export async function partitionTests(root, files) {
  const shared = [];
  const isolated = [];
  for (const file of files) {
    let text = "";
    try {
      text = await readFile(resolve(root, file), "utf8");
    } catch {
      isolated.push(file);
      continue;
    }
    if (text.includes("pglite-test-db") || text.includes(OWN_PROCESS_MARKER)) isolated.push(file);
    else shared.push(file);
  }
  return { shared, isolated };
}

/** The flag that runs every file in one process, or null if this Node lacks it. */
export function sharedProcessFlag(flags = process.allowedNodeEnvironmentFlags) {
  if (flags.has("--test-isolation")) return "--test-isolation=none";
  const [major, minor] = process.versions.node.split(".").map(Number);
  // Node 22.8 added the experimental spelling, without listing it in allowedNodeEnvironmentFlags.
  if (major > 22 || (major === 22 && minor >= 8)) return "--experimental-test-isolation=none";
  return null;
}

function runNodeTest(root, args, stdio) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "--test", ...args], {
      cwd: root,
      stdio,
    });
    let buffered = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (buffered += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => (buffered += chunk));
    child.once("error", reject);
    child.once("close", (code, signal) => resolvePromise({ code, signal, output: buffered }));
  });
}

/**
 * Runs `files` when given, otherwise every test under src/.
 *
 * A process per file costs about 0.2 s of CPU each just to start and load
 * modules, which was nine tenths of the suite's CPU. So most files share one
 * process, and the rest run in their own processes at the same time. The shared
 * run streams its output; the other run's output follows once both finish.
 * VELO_TEST_ISOLATION=process gives every file its own process again.
 */
export async function runTypeScriptTests(root = process.cwd(), files = []) {
  const tests = files.length > 0 ? files : await discoverTypeScriptTests(root);
  if (tests.length === 0) throw new TypeScriptTestDiscoveryError(root);

  const flag = process.env.VELO_TEST_ISOLATION === "process" ? null : sharedProcessFlag();
  const { shared, isolated } =
    flag === null ? { shared: [], isolated: tests } : await partitionTests(root, tests);

  const runs = [];
  if (shared.length > 0) {
    runs.push(runNodeTest(root, ["--import", SHARED_PROCESS_GUARD, flag, ...shared], "inherit"));
  }
  if (isolated.length > 0) {
    // Buffered only when it would otherwise interleave with the shared run.
    const stdio = shared.length > 0 ? ["ignore", "pipe", "pipe"] : "inherit";
    runs.push(runNodeTest(root, isolated, stdio));
  }
  const results = await Promise.all(runs);
  // Before any signal is reported: one run being killed must not hide the other's failures.
  for (const { output } of results) if (output) process.stdout.write(output);
  const killed = results.find(({ signal }) => signal !== null);
  if (killed) throw new TypeScriptTestProcessError(killed.signal);
  return results.every(({ code }) => code === 0) ? 0 : 1;
}

async function main() {
  try {
    process.exitCode = await runTypeScriptTests(process.cwd(), process.argv.slice(2));
  } catch (error) {
    if (error instanceof Error) console.error(error.message);
    else console.error("TypeScript test runner failed with a non-Error value");
    process.exitCode = 1;
  }
}

const entryPath = process.argv[1];
if (entryPath !== undefined && fileURLToPath(import.meta.url) === resolve(entryPath)) {
  await main();
}

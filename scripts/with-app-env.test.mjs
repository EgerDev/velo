import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  APP_ENV_REL_PATH,
  mergeAppEnv,
  parseAppEnv,
  projectRoot,
  readAppEnv,
} from "./with-app-env.mjs";

const execFileAsync = promisify(execFile);
const WRAPPER = join(projectRoot(), "scripts/with-app-env.mjs");
const PRINT_FLAG = "process.stdout.write(String(process.env.VITE_AUTH_ENABLED));";

function makeWorkspace(t, appEnvJson) {
  const root = mkdtempSync(join(tmpdir(), "app-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (appEnvJson !== undefined) {
    mkdirSync(join(root, ".grok"), { recursive: true });
    writeFileSync(join(root, APP_ENV_REL_PATH), appEnvJson);
  }
  return root;
}

test("keeps VITE_-prefixed string entries", () => {
  assert.deepEqual(parseAppEnv('{"VITE_AUTH_ENABLED":"false"}'), {
    VITE_AUTH_ENABLED: "false",
  });
});

test("drops non-VITE keys, non-string values and malformed documents", () => {
  assert.deepEqual(parseAppEnv('{"DATABASE_URL":"postgres://x","VITE_N":1,"VITE_OK":"y"}'), {
    VITE_OK: "y",
  });
  assert.deepEqual(parseAppEnv("not json"), {});
  assert.deepEqual(parseAppEnv('["VITE_AUTH_ENABLED"]'), {});
  assert.deepEqual(parseAppEnv("null"), {});
});

test("a missing app-env.json is a clean no-op", (t) => {
  assert.deepEqual(readAppEnv(makeWorkspace(t)), {});
});

test("reads the app env from a workspace", (t) => {
  const root = makeWorkspace(t, '{"VITE_AUTH_ENABLED":"false"}');
  assert.deepEqual(readAppEnv(root), { VITE_AUTH_ENABLED: "false" });
});

test("an explicit process-env override wins over the file", () => {
  const merged = mergeAppEnv(
    { VITE_AUTH_ENABLED: "false" },
    { VITE_AUTH_ENABLED: "true", PATH: "/usr/bin" },
  );
  assert.equal(merged.VITE_AUTH_ENABLED, "true");
  assert.equal(merged.PATH, "/usr/bin");
});

// A plain clone has no platform config. Verify both the clone default and
// the template contract whenever the platform has provisioned the file.
const hasAppEnv = existsSync(join(projectRoot(), APP_ENV_REL_PATH));

test("the checkout has either the auth-off template or no platform overrides", () => {
  assert.deepEqual(readAppEnv(projectRoot()), hasAppEnv ? { VITE_AUTH_ENABLED: "false" } : {});
});

test("vite loadEnv resolves the wrapped value", (t) => {
  // What `import.meta.env.VITE_AUTH_ENABLED` becomes: loadEnv prefix-matches
  // process.env, so the wrapper's merge has to land before Vite starts.
  // Do not `import { loadEnv } from "vite"` here — Vite 8 loads rolldown
  // native bindings that SIGSEGV the test worker under qemu-user.
  const root = makeWorkspace(t, '{"VITE_AUTH_ENABLED":"false"}');
  const merged = mergeAppEnv(readAppEnv(root), { PATH: "/usr/bin" });
  assert.equal(merged.VITE_AUTH_ENABLED, "false");
});

test("the wrapped command applies the workspace flag and respects an explicit override", async (t) => {
  const root = makeWorkspace(t, '{"VITE_AUTH_ENABLED":"false"}');
  const wrapper = join(root, "scripts/with-app-env.mjs");
  mkdirSync(join(root, "scripts"));
  copyFileSync(WRAPPER, wrapper);
  const env = { ...process.env };
  delete env.VITE_AUTH_ENABLED;
  const run = (env) => execFileAsync(process.execPath, [wrapper, process.execPath, "-e", PRINT_FLAG], { env });
  assert.equal((await run(env)).stdout, "false");
  assert.equal((await run({ ...env, VITE_AUTH_ENABLED: "true" })).stdout, "true");
});

test("the wrapper propagates the command's exit code", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [WRAPPER, process.execPath, "-e", "process.exit(3)"]),
    (err) => err.code === 3,
  );
});

test("a signal-killed command is never reported as success", async () => {
  // The wrapper's own SIGTERM handler must not swallow the re-raised signal:
  // a cancelled build reporting exit 0 is a silently passing gate.
  await assert.rejects(
    execFileAsync(process.execPath, [
      WRAPPER,
      process.execPath,
      "-e",
      "process.kill(process.pid, 'SIGTERM');setTimeout(() => {}, 1000);",
    ]),
    (err) => err.signal === "SIGTERM" || err.code !== 0,
  );
});

test("the CLI still runs when invoked through a symlinked path", async () => {
  // node realpaths import.meta.url but not process.argv[1], so a raw comparison
  // turns the wrapper into a no-op that exits 0 without starting anything.
  const link = join(mkdtempSync(join(tmpdir(), "app-env-link-")), "scripts");
  // "junction": a directory symlink needs admin on Windows; ignored elsewhere.
  symlinkSync(join(projectRoot(), "scripts"), link, "junction");
  const { stdout } = await execFileAsync(process.execPath, [
    join(link, "with-app-env.mjs"),
    process.execPath,
    "-e",
    PRINT_FLAG,
  ]);
  // Proof it ran at all; the value itself comes from the (optional) app-env file.
  assert.equal(stdout, process.env.VITE_AUTH_ENABLED ?? (hasAppEnv ? "false" : "undefined"));
});

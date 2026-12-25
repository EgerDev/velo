import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const runnerPath = join(projectRoot, "scripts/run-ts-tests.mjs");

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "velo-ts-tests-"));
  try {
    await mkdir(join(root, "src/lib/nested"), { recursive: true });
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("Given the npm test command, when its phases are inspected, then script tests remain and TypeScript tests delegate to discovery", async () => {
  // Given
  const packageJson = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));

  // When
  const testCommand = packageJson.scripts.test;

  // Then
  // Double quotes: cmd.exe keeps single quotes, so node got a literal pattern and ran nothing.
  assert.equal(testCommand, 'node --test "scripts/**/*.test.mjs" && node scripts/run-ts-tests.mjs');
});

test("Given nested TypeScript tests, when discovery runs, then every path is returned in sorted order", async () => {
  await withFixture(async (root) => {
    // Given
    await writeFile(join(root, "src/z.test.ts"), "");
    await writeFile(join(root, "src/lib/a.test.ts"), "");
    await writeFile(join(root, "src/lib/nested/m.test.ts"), "");
    await writeFile(join(root, "src/lib/nested/not-a-test.ts"), "");

    // When
    const { discoverTypeScriptTests } = await import("./run-ts-tests.mjs");
    const discovered = await discoverTypeScriptTests(root);

    // Then
    assert.deepEqual(discovered, [
      "src/lib/a.test.ts",
      "src/lib/nested/m.test.ts",
      "src/z.test.ts",
    ]);
  });
});

test("Given no TypeScript tests, when the runner starts, then it fails instead of reporting success", async () => {
  await withFixture(async (root) => {
    // Given
    const environment = { ...process.env, NODE_TEST_CONTEXT: undefined };

    // When
    const result = spawnSync(process.execPath, [runnerPath], {
      cwd: root,
      encoding: "utf8",
      env: environment,
    });

    // Then
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /No TypeScript tests discovered/);
  });
});

test("Given an intentionally failing fixture, when the runner starts, then Node names and executes it", async () => {
  await withFixture(async (root) => {
    // Given
    const fixturePath = join(root, "src/lib/new-proxy-fixture.test.ts");
    await writeFile(
      fixturePath,
      'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("proxy fixture sentinel", () => assert.fail("AUTO_DISCOVERY_SENTINEL"));\n',
    );

    // When
    const result = spawnSync(process.execPath, [runnerPath], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });

    // Then
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0);
    assert.match(output, /proxy fixture sentinel/);
    assert.match(output, /AUTO_DISCOVERY_SENTINEL/);
  });
});

test("Given file arguments, when the runner starts, then only those files run", async () => {
  await withFixture(async (root) => {
    // Given
    for (const name of ["wanted", "other"]) {
      await writeFile(
        join(root, `src/lib/${name}.test.ts`),
        `import test from "node:test";\ntest("${name} sentinel", () => {});\n`,
      );
    }
    const run = (file) =>
      spawnSync(process.execPath, [runnerPath, file], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      });

    // When
    const result = run("src/lib/wanted.test.ts");

    // Then
    assert.equal(result.status, 0);
    assert.match(result.stdout, /wanted sentinel/);
    assert.doesNotMatch(result.stdout, /other sentinel/);
    assert.notEqual(run("src/lib/missing.test.ts").status, 0, "a typo must not pass");
  });
});

test("Given a removed fixture, when discovery runs again, then stale paths are not retained", async () => {
  await withFixture(async (root) => {
    // Given
    const fixturePath = join(root, "src/lib/transient.test.ts");
    await writeFile(fixturePath, "");
    const { discoverTypeScriptTests } = await import("./run-ts-tests.mjs");
    assert.deepEqual(await discoverTypeScriptTests(root), ["src/lib/transient.test.ts"]);

    // When
    await rm(fixturePath);
    const discovered = await discoverTypeScriptTests(root);

    // Then
    assert.deepEqual(discovered, []);
  });
});

test("Given files that need their own process, when tests are partitioned, then only those leave the shared process", async () => {
  await withFixture(async (root) => {
    // Given
    await writeFile(join(root, "src/lib/plain.test.ts"), 'import test from "node:test";\n');
    await writeFile(
      join(root, "src/lib/db.test.ts"),
      'import { freshTestDatabase } from "../../scripts/pglite-test-db.mjs";\n',
    );
    await writeFile(join(root, "src/lib/marked.test.ts"), "// test-isolation: process\n");

    // When
    const { partitionTests } = await import("./run-ts-tests.mjs");
    const result = await partitionTests(root, [
      "src/lib/plain.test.ts",
      "src/lib/db.test.ts",
      "src/lib/marked.test.ts",
      "src/lib/missing.test.ts",
    ]);

    // Then
    assert.deepEqual(result, {
      shared: ["src/lib/plain.test.ts"],
      isolated: ["src/lib/db.test.ts", "src/lib/marked.test.ts", "src/lib/missing.test.ts"],
    });
  });
});

/** Runs a shared file holding `source` beside an isolated file that always fails. */
async function runBesideFailingIsolatedFile(root, source) {
  await writeFile(join(root, "src/lib/shared.test.ts"), source);
  await writeFile(
    join(root, "src/lib/own.test.ts"),
    '// test-isolation: process\nimport test from "node:test";\nimport assert from "node:assert/strict";\ntest("own", () => assert.fail("OWN_PROCESS_SENTINEL"));\n',
  );
  const result = spawnSync(process.execPath, [runnerPath], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("Given a shared and an isolated file, when the runner starts, then both run and one failure fails the run", async () => {
  await withFixture(async (root) => {
    const { status, output } = await runBesideFailingIsolatedFile(
      root,
      'import test from "node:test";\ntest("shared sentinel", () => {});\n',
    );
    assert.notEqual(status, 0);
    assert.match(output, /shared sentinel/);
    assert.match(output, /OWN_PROCESS_SENTINEL/);
  });
});

test("Given a shared file that calls process.exit(0), when the runner starts, then the run fails and other files still run", async () => {
  await withFixture(async (root) => {
    // Given
    await writeFile(join(root, "src/lib/exits.test.ts"), "process.exit(0);\n");
    await writeFile(
      join(root, "src/lib/other.test.ts"),
      'import test from "node:test";\ntest("other sentinel", () => {});\n',
    );

    // When
    const result = spawnSync(process.execPath, [runnerPath], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });

    // Then
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0);
    assert.match(output, /was called in the shared test process/);
    assert.match(output, /other sentinel/);
  });
});

test(
  "Given a shared process killed by a signal, when the runner ends, then the isolated failures are still printed",
  { skip: process.platform === "win32" && "no signals on Windows" },
  async () => {
    await withFixture(async (root) => {
      const { status, output } = await runBesideFailingIsolatedFile(
        root,
        'import test from "node:test";\ntest("dies", () => { process.kill(process.pid, "SIGKILL"); });\n',
      );
      assert.notEqual(status, 0);
      assert.match(output, /terminated by SIGKILL/);
      assert.match(output, /OWN_PROCESS_SENTINEL/);
    });
  },
);

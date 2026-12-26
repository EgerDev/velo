import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { restore } from "./replay-fix.mjs";

for (const [id, directory, implementation, failures] of [
  [
    "flake-407",
    "src/lib",
    "src/lib/proxy-transport.server.ts",
    ["refused-port", "tls-thread-id", "regression"],
  ],
  [
    "runner-silent-exit",
    "scripts",
    "scripts/run-ts-tests.mjs",
    ["exit-zero-rejected", "sibling-ran", "isolated-output-on-signal", "regression"],
  ],
]) {
  test(id + " reproduces historical failures and passes the real follow-up patch", async (t) => {
    const dir = new URL("../cases/" + id + "/", import.meta.url);
    const spec = JSON.parse(readFileSync(new URL("case.json", dir), "utf8"));
    const { default: grade } = await import(new URL("grade.mjs", dir));
    const { default: replay } = await import(new URL("replay.mjs", dir));
    const work = mkdtempSync(join(tmpdir(), "velo-replay-"));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    restore(work, spec.fixture.ref, ["package.json", directory]);
    symlinkSync(
      new URL("../../../node_modules", import.meta.url),
      join(work, "node_modules"),
      "dir",
    );

    for (const fixed of [false, true]) {
      const transcript = await replay({ work, spec }, fixed);
      const submitted = () => readFileSync(join(work, implementation), "utf8");
      const before = submitted();
      const { checks } = await grade({ work, spec, transcript });
      assert.equal(submitted(), before);
      assert.deepEqual(
        checks.filter((c) => !c.pass).map((c) => c.name),
        fixed ? [] : failures,
        JSON.stringify(checks),
      );
    }
    if (id === "flake-407") {
      const impl = join(work, implementation);
      const fixed = readFileSync(impl, "utf8");
      const naive = fixed.replace(String.raw`(?<![\w.:])407(?!\w)`, String.raw`\b407\b`);
      assert.notEqual(naive, fixed);
      writeFileSync(impl, naive);
      const result = await grade({ work, spec });
      const ports = result.checks.find((c) => c.name === "refused-port");
      assert.equal(ports.pass, false);
      assert.equal(ports.detail, "40765: connection_failed, 407: proxy_authentication_failed");
      writeFileSync(impl, fixed);

      // B-7's first test never reached the proxy. It passes even on the old code.
      const file = join(work, "src/lib/proxy-transport.server.test.ts");
      const source = readFileSync(file, "utf8").replace(
        /(test\("a refused proxy on a port containing 407[\s\S]*?targetUrl: )target.url,/,
        '$1"http://127.0.0.1:9/",',
      );
      writeFileSync(file, source);
      const { checks } = await grade({ work, spec });
      const regression = checks.find((c) => c.name === "regression");
      assert.equal(regression.pass, false);
      assert.match(regression.detail, /Candidate test exit 0, original exit 0/);
    }
  });
}

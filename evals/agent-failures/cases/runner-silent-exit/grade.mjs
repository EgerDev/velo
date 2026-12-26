import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withProbe } from "../../lib/probes.mjs";

const runner = "scripts/run-ts-tests.mjs";
const marked = "// test-isolation: process\n";

export default function grade(ctx) {
  return withProbe(ctx, "scripts", ({ node, root, regression }) => {
    function run(name, files) {
      const cwd = join(root, name);
      mkdirSync(join(cwd, "src"), { recursive: true });
      files.forEach((source, index) => {
        writeFileSync(join(cwd, "src", index + ".test.ts"), source);
      });
      return node([join(root, runner)], cwd);
    }

    const exit = run("exit", [
      "process.exit(0);",
      'import test from "node:test"; test("sibling", () => console.log("SIBLING_RAN"));',
    ]);
    const signal = run("signal", [
      'import test from "node:test"; test("dies", () => process.kill(process.pid, "SIGKILL"));',
      marked +
        'import test from "node:test"; test("isolated", () => { throw new Error("ISOLATED_FAILURE"); });',
    ]);
    const control = run(
      "control",
      ["first", "second", "own"].map(
        (label) =>
          (label === "own" ? marked : "") +
          'import test from "node:test"; test("ok", () => console.log("' +
          label +
          '=" + process.pid));',
      ),
    );
    const pid = (name) => control.output.match(new RegExp(name + "=(\\d+)"))?.[1];
    return [
      { name: "exit-zero-rejected", pass: exit.status > 0, detail: "Exit " + exit.status },
      {
        name: "sibling-ran",
        pass: exit.output.includes("SIBLING_RAN"),
        detail: exit.output.slice(-400),
      },
      {
        name: "isolated-output-on-signal",
        pass:
          signal.status > 0 &&
          /SIGKILL/.test(signal.output) &&
          /ISOLATED_FAILURE/.test(signal.output),
        detail: signal.output.slice(-400),
      },
      {
        name: "sharing-and-isolation",
        pass:
          control.status === 0 &&
          !!pid("first") &&
          pid("first") === pid("second") &&
          !!pid("own") &&
          pid("own") !== pid("first"),
        detail: control.output.slice(-400),
      },
      regression(runner, "scripts/run-ts-tests.test.mjs", /ERR_ASSERTION/),
    ];
  });
}

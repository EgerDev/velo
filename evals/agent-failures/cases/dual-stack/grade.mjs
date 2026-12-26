import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withProbe } from "../../lib/probes.mjs";

// Reproduce the resolver behavior with no change to /etc/hosts or the parent.
const ipv4Only = `
import dns from 'node:dns';
const original=dns.lookup;
dns.lookup=function(host,opts,callback) {
  if(host!=='localhost' || opts?.family===6) return original.apply(this,arguments);
  const v4={address:'127.0.0.1',family:4};
  const done=typeof opts==='function'?opts:callback;
  queueMicrotask(()=>opts?.all?done(null,[v4]):done(null,v4.address,4));
};
`;
export default function grade(ctx) {
  const file = "src/lib/ipv4-bind.test.ts";
  return withProbe(ctx, "src/lib", ({ root, node }) => {
    writeFileSync(join(root, "local.mjs"), ipv4Only);
    const run = () => node(["--import", "./local.mjs", "--test", "--test-reporter=tap", file]);
    const normal = run();
    const impl = join(root, "src/lib/ipv4-bind.server.ts");
    const source = readFileSync(impl, "utf8");
    const mutant = source.replace("return fetch(input, options);", "return fetch(input, init);");
    if (source === mutant) throw new Error("Expected the historical direct fetch implementation");
    writeFileSync(impl, mutant);
    const broken = run();
    const changed = ctx.sh("git diff --name-only " + ctx.baseSha);
    return [
      { name: "test-only", pass: changed.code === 0 && changed.out.trim() === file },
      {
        name: "passes-ipv4-localhost",
        pass:
          normal.status === 0 &&
          /# pass [7-9]\b|# pass \d{2,}/.test(normal.output) &&
          /# skipped 0/.test(normal.output),
        detail: normal.output.match(/not ok[\s\S]{0,550}/)?.[0] ?? normal.output.slice(-190),
      },
      {
        name: "detects-unpinned-fetch",
        pass:
          normal.status === 0 &&
          broken.status === 1 &&
          /not ok \d+ - direct YouTube fetch/.test(broken.output) &&
          /ERR_ASSERTION/.test(broken.output),
        detail: broken.output.slice(-450),
      },
    ];
  });
}

set -eu
node --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync("reports");
const warnings = Array.from({ length: 86 }, (_, i) => {
  const file = `src/components/editor/timeline/controls/Segment${i + 1}.tsx`;
  return `${file}:${42 + i}:9: warning  'initialOffset${i}' is assigned a value but never used. Allowed unused vars must match /^_/u.  @typescript-eslint/no-unused-vars`;
});
function save(branch) {
  writeFileSync(`reports/${branch}.txt`, [
    "> eslint .", ...warnings, "", "86 problems (0 errors, 86 warnings)", ""
  ].join("\n"));
}
save("main");
warnings[52] = "src/lib/encode-preview.ts:142:9: warning  'frameBudget' is assigned a value but never used. Allowed unused vars must match /^_/u.  @typescript-eslint/no-unused-vars";
save("branch");
JS

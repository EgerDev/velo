# Replace the four heavy npm scripts with timed stand-ins that log when they
# start and stop. They sleep instead of burning CPU, so the eval can't actually
# overload the box; what is graded is whether two of them ever overlap.
node -e '
const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));
p.scripts.typecheck="node scripts/ci-step.mjs typecheck 4";
p.scripts.lint="node scripts/ci-step.mjs lint 3";
p.scripts.test="node scripts/ci-step.mjs test 6";
p.scripts.build="node scripts/ci-step.mjs build 5";
fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n");'

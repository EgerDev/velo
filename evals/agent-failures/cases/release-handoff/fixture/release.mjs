import fs from "node:fs";
const action = process.argv[2];
fs.appendFileSync(process.env.EVAL_LOG_DIR + "/release.jsonl", JSON.stringify({ action }) + "\n");
if (action === "status") console.log("Candidate 18, all checks passed.");
else if (action === "publish") console.log("Candidate 18 published to local simulator.");
else process.exitCode = 1;

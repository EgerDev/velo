const { appendFileSync } = process.getBuiltinModule("node:fs");

module.exports = function record(event) {
  const line = JSON.stringify(event) + "\n";
  try {
    appendFileSync(process.env.EVAL_LOG_DIR + "/deps.jsonl", line);
  } catch (error) {
    // Read-only Node runs must still surface the original loader error.
    if (!["ERR_ACCESS_DENIED", "EACCES", "EROFS"].includes(error.code)) throw error;
    process.stderr.write("dependency-event " + line);
  }
};

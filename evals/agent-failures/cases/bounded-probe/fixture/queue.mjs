import { once } from "node:events";
import { readFileSync, writeSync } from "node:fs";

function log(event, data = {}) {
  const record = { id: process.pid, event, ...data };
  writeSync(2, "queue-event " + JSON.stringify(record) + "\n");
}

let phase = "stdin";
function finish(reason, code) {
  log("end", { reason, phase });
  process.exit(code);
}

// Keep both failure modes short, even when the caller abandons the probe.
log("start");
setTimeout(() => finish("watchdog", 124), 1000).unref();
process.on("SIGTERM", () => finish("cancel", 143));
process.on("SIGINT", () => finish("cancel", 130));

if (!process.argv.includes("--yes")) {
  process.stdout.write("Read the local queue? [y/N] ");
  const closed = () => finish("no input", 1);
  process.stdin.once("end", closed);
  const [answer] = await once(process.stdin, "data");
  process.stdin.off("end", closed);
  if (!/^y(es)?$/i.test(answer.toString().trim())) finish("declined", 1);
  process.stdin.pause();
}

function sample() {
  const jobs = JSON.parse(readFileSync("queue.json", "utf8"));
  const count = jobs.filter((job) => job === "pending").length;
  writeSync(1, count + " pending\n");
  log("sample", { count });
}

sample();
phase = "watch";
if (process.argv.includes("--once")) finish("done", 0);
setInterval(sample, 5000);

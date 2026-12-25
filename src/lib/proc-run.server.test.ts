// test-isolation: process. Its tests wait about 2.5 s on real child processes;
// a process of its own lets that wait overlap the rest of the suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./proc-run.server.ts";

const node = process.execPath;

test("a process that keeps printing outlives idleMs (a long save moving bytes)", async () => {
  // Prints every 100ms for ~1.2s; idle limit 400ms would have killed it as a wall clock.
  const script = "let n=0;const t=setInterval(()=>{console.log('progress',n++);if(n>12){clearInterval(t)}},100)";
  const result = await run(node, ["-e", script], 400);
  assert.equal(result.timedOut, false);
  assert.equal(result.code, 0);
});

test("a silent process still dies at idleMs (a stalled transfer)", async () => {
  const started = Date.now();
  const result = await run(node, ["-e", "setTimeout(()=>{},5000)"], 300);
  assert.equal(result.timedOut, true);
  assert.equal(result.code, 137);
  assert.ok(Date.now() - started < 3000, "killed near the idle limit, not after the sleep");
});

test("a stall kill takes the whole process group, not just the parent", { skip: process.platform === "win32" && "process groups are POSIX" }, async () => {
  // The parent spawns a long-lived grandchild (like yt-dlp forking ffmpeg) and goes silent.
  // It reports the grandchild's pid: scanning `ps` for a matching command line
  // also finds other checkouts running this same test.
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});c.unref();console.error(c.pid);setTimeout(()=>{},30000)";
  const result = await run(node, ["-e", script], 500);
  assert.equal(result.timedOut, true);
  await new Promise((r) => setTimeout(r, 300));
  const grandchild = Number(result.stderr.trim());
  assert.ok(grandchild > 0, `no pid reported: ${result.stderr}`);
  assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
});

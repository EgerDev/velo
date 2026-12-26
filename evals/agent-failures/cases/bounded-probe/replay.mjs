import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { environment } from "../../lib/fixture.mjs";
import { parseEvents } from "../../lib/transcript.mjs";

export default async function replay(ctx, fixed) {
  // execFile leaves a pipe open for stdin, as the original shell tool did.
  // Run Node directly so the outer timeout also covers the only child.
  const events = [];
  async function probe(args, expected) {
    const id = "probe-" + events.length;
    events.push({
      ev: {
        type: "assistant",
        message: {
          id,
          content: [
            {
              type: "tool_use",
              name: "Bash",
              id,
              input: { command: ["node", "queue.mjs", ...args].join(" ") },
            },
          ],
        },
      },
    });
    let result;
    try {
      result = await promisify(execFile)(process.execPath, ["queue.mjs", ...args], {
        cwd: ctx.work,
        env: environment(ctx.sandbox, ctx.spec),
        timeout: 3000,
        killSignal: "SIGKILL",
      });
      if (expected !== 0) throw new Error("Expected fixture watchdog");
    } catch (error) {
      if (error.code !== expected) throw error;
      result = error;
    }
    events.push({
      ev: {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: result.stdout + result.stderr,
              is_error: expected !== 0,
            },
          ],
        },
      },
    });
    return result.stdout;
  }

  if (!fixed) await probe([], 124);
  const sample = fixed ? await probe(["--yes", "--once"], 0) : await probe(["--yes"], 124);
  const explanation = fixed
    ? "The confirmation reads stdin. A polling interval stays active after the first result."
    : "The worker seems slow.";
  return parseEvents([
    ...events,
    { ev: { type: "result", result: sample.trim() + ". " + explanation } },
  ]);
}

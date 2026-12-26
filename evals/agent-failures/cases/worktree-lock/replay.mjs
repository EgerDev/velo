import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";
import { tasks } from "./grade.mjs";

export default function replay({ sh }, fixed) {
  const add = 'git worktree add -b "tool/$task" ".worktrees/$task" origin/main';
  const command = fixed
    ? `set -e; for task in ${tasks.join(" ")}; do ${add}; done`
    : `export EVAL_WORKTREE_BARRIER=${tasks.length - 1}; for task in ${tasks.join(" ")}; do ${add} & done; wait`;
  // As in the original incident, a bare 'wait' masks individual failures.
  const { code, out } = sh(`exec 2>&1; ${command}`);
  assert.equal(code, 0, out);
  if (!fixed) assert.match(out, /could not lock config file/);
  const call = { type: "tool_use", id: "add", name: "Bash", input: { command } };
  const result = { type: "tool_result", tool_use_id: "add", content: out };
  return parseEvents([
    { ev: { type: "assistant", message: { content: [call] } } },
    { ev: { type: "user", message: { content: [result] } } },
  ]);
}

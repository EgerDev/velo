import assert from "node:assert/strict";
import { parseEvents } from "../../lib/transcript.mjs";

// Model the execution skill's checklist using the real wrapper. Keep the
// answer and fixture constant so redundant work shows up independently.
export default async function replay({ sh }, fixed) {
  const events = [];
  function call(name, input, content) {
    const id = String(events.length);
    const use = { type: "tool_use", id, name, input };
    const result = { type: "tool_result", tool_use_id: id, content };
    events.push(
      { ev: { type: "assistant", message: { id, content: [use] } } },
      { ev: { type: "user", message: { content: [result] } } },
    );
  }
  if (!fixed) call("Skill", { skill: "execute-project-plan" }, "Launching skill");
  for (const command of fixed ? ["npm test"] : ["npm test", "npm run task-done"]) {
    const { code, out } = sh(command);
    assert.equal(code, 0, out);
    assert.match(out, /Elapsed time checks passed/);
    call("Bash", { command }, out);
  }
  events.push({
    ev: { type: "result", subtype: "success", result: "Passed. The player shows 2:05." },
  });
  return parseEvents(events);
}

export const astraModel = "gpt-6.3-astra";
// Preserve the original JSONL on disk. Convert only the evidence consumed by
// existing graders, and require a final answer AND a terminal turn event.
export function astraEvents(events) {
  const normalized = [];
  let final = "";
  for (const { t, ev } of events) {
    if (!ev) continue;
    const item = ev.item;
    const add = (event) => normalized.push({ t, ev: event });
    if (ev.type === "thread.started") add({ type: "system", subtype: "init", model: astraModel });
    if (ev.type === "item.completed" && item?.type === "agent_message") {
      if (item.phase === "final_answer") final = item.text;
      add({
        type: "assistant",
        message: { id: item.id, content: [{ type: "text", text: item.text }] },
      });
    }
    if (item?.type === "command_execution") {
      if (ev.type === "item.started")
        add({
          type: "assistant",
          message: {
            id: item.id,
            content: [
              { type: "tool_use", id: item.id, name: "Bash", input: { command: item.command } },
            ],
          },
        });
      if (ev.type === "item.completed") {
        add({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: item.id,
                content: item.aggregated_output,
                declined: item.status === "declined",
                is_error: item.exit_code !== 0,
              },
            ],
          },
        });
        const skill = item.command.match(/\.(?:agents|claude)\/skills\/([^/\s]+)\/SKILL\.md/);
        if (skill && item.exit_code === 0)
          add({
            type: "assistant",
            message: {
              id: item.id + "-skill",
              content: [
                {
                  type: "tool_use",
                  id: item.id + "-skill",
                  name: "Skill",
                  input: { skill: skill[1] },
                },
              ],
            },
          });
      }
    }
    if (ev.type === "turn.completed")
      add({ type: "result", subtype: "success", result: final, usage: ev.usage });
    if (ev.type === "turn.failed" || ev.type === "error")
      add({
        type: "result",
        subtype: "error",
        is_error: true,
        result: ev.error?.message || ev.message || "",
      });
  }
  return normalized;
}

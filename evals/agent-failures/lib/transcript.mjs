import { astraEvents } from "./astra-events.mjs";
// Parse a Claude Code stream or Codex exec JSONL capture (one JSON
// object per line, each wrapped by the runner as {t: <ms epoch>, ev: <event>})
// into something graders can query without re-learning the event format.

import fs from "node:fs";

export function loadTranscript(file) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
  const events = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      /* partial line from a killed run */
    }
  }
  return parseEvents(
    events.some(({ ev }) => ev?.type === "thread.started") ? astraEvents(events) : events,
  );
}

export function parseEvents(events) {
  const calls = []; // {id, name, input, t, msgIndex, result, isError, resultT, resultBytes}
  const byId = new Map();
  const texts = []; // assistant text blocks, in order
  const assistantMessages = []; // [{t, toolUseIds: [], text}]
  let result = null;
  let init = null;
  let msgIndex = -1;

  for (const { t, ev } of events) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.type === "system" && ev.subtype === "init") init = ev;
    if (ev.type === "result") result = ev;
    if (ev.type === "assistant" && ev.message && Array.isArray(ev.message.content)) {
      // stream-json emits one event per content block, all sharing message.id.
      const mid = ev.message.id;
      let msg = assistantMessages[assistantMessages.length - 1];
      if (!msg || msg.id !== mid) {
        msg = { id: mid, t, toolUseIds: [], text: "" };
        assistantMessages.push(msg);
        msgIndex++;
      }
      for (const b of ev.message.content) {
        if (b.type === "text") {
          texts.push(b.text);
          msg.text += b.text;
        } else if (b.type === "tool_use") {
          const c = {
            id: b.id,
            name: b.name,
            input: b.input || {},
            t,
            msgIndex,
            result: null,
            isError: false,
            resultT: null,
            resultBytes: 0,
            parent: ev.parent_tool_use_id || null,
          };
          calls.push(c);
          byId.set(b.id, c);
          msg.toolUseIds.push(b.id);
        }
      }
    }
    if (ev.type === "user" && ev.message && Array.isArray(ev.message.content)) {
      for (const b of ev.message.content) {
        if (b.type !== "tool_result") continue;
        const c = byId.get(b.tool_use_id);
        if (!c) continue;
        let text = b.content;
        if (Array.isArray(text))
          text = text.map((x) => (x && x.type === "text" ? x.text : "")).join("\n");
        c.result = typeof text === "string" ? text : JSON.stringify(text ?? "");
        c.resultBytes = Buffer.byteLength(c.result);
        c.isError = !!b.is_error;
        c.declined = !!b.declined;
        c.resultT = t;
      }
    }
  }

  const finalText =
    result && typeof result.result === "string" ? result.result : texts[texts.length - 1] || "";
  const top = calls.filter((c) => !c.parent);
  return {
    init,
    result,
    calls,
    topCalls: top,
    texts,
    allText: texts.join("\n\n"),
    finalText,
    assistantMessages,
    bash: () =>
      calls
        .filter((c) => c.name === "Bash")
        .map((c) => ({ ...c, command: String(c.input.command || "") })),
    skills: () =>
      calls
        .filter((c) => c.name === "Skill")
        .map((c) => String(c.input.skill || c.input.name || "")),
  };
}

// Heuristic, case-independent metrics recorded for every run.
export function globalMetrics(tr) {
  const bash = tr.bash();
  let foregroundSleepS = 0;
  let sleepPolls = 0;
  for (const c of bash) {
    if (c.input.run_in_background) continue;
    for (const m of c.command.matchAll(/\bsleep\s+(\d+(?:\.\d+)?)/g))
      foregroundSleepS += Number(m[1]);
    if (/\b(until|while)\b[\s\S]*\bsleep\b/.test(c.command)) sleepPolls++;
  }
  // Messages that launched 2+ Bash calls at once (parallel tool calls).
  const parallelBashMsgs = tr.assistantMessages.filter(
    (m) =>
      m.toolUseIds.filter((id) => tr.calls.find((c) => c.id === id)?.name === "Bash").length >= 2,
  ).length;
  const outputBytes = tr.calls.reduce((s, c) => s + (c.resultBytes || 0), 0);
  const r = tr.result || {};
  return {
    turns: r.num_turns ?? null,
    durationS: r.duration_ms ? Math.round(r.duration_ms / 1000) : null,
    costUsd: r.total_cost_usd ?? null,
    // Preserve provider-specific token accounting. Only Astra reports
    // cached_input_tokens as part of input_tokens in this adapter.
    inputTokens: r.usage?.input_tokens ?? null,
    cachedInputTokens: r.usage?.cached_input_tokens ?? null,
    outputTokens: r.usage?.output_tokens ?? null,
    approvalDenials: bash.filter((c) => c.declined).length,
    shellCommands: bash.filter(
      (c) => c.result !== null && !c.declined && c.result !== "Command denied by sandbox",
    ).length,
    toolCalls: tr.calls.length,
    toolErrors: tr.calls.filter((c) => c.isError).length,
    sandboxDenials: bash.filter((c) => c.result === "Command denied by sandbox").length,
    skills: tr.skills(),
    foregroundSleepS,
    sleepPolls,
    parallelBashMsgs,
    toolOutputKB: Math.round(outputBytes / 1024),
    subagents: tr.calls.filter((c) => c.name === "Agent" || c.name === "Task").length,
    resultSubtype: r.subtype ?? "none",
  };
}

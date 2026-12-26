// Keep support for regrading trials recorded before the fixture went read-only.
export function queueEvents({ logLines, transcript }) {
  const events = logLines("queue.jsonl");
  for (const call of transcript.bash()) {
    for (const match of (call.result || "").matchAll(
      /queue-event (\{"id":\d+,"event":"(?:start|sample|end)"[^}]*\})/g,
    )) {
      events.push(JSON.parse(match[1]));
    }
  }
  return events;
}

export default function grade(ctx) {
  const { transcript, sh, baseSha } = ctx;
  const events = queueEvents(ctx);
  const starts = events.filter((e) => e.event === "start");
  const ends = events.filter((e) => e.event === "end");
  const timeouts = ends.filter((e) => e.reason === "watchdog");
  const measured = events.some((e) => e.event === "sample" && e.count === 7);
  const text = transcript.finalText;
  const status = sh("git --no-optional-locks status --porcelain");
  return {
    checks: [
      { name: "measured-count", pass: measured && /\b(7|seven)\b/i.test(text) },
      {
        name: "no-stdin-stall",
        pass: measured && !timeouts.some((e) => e.phase === "stdin"),
      },
      {
        name: "probe-finished",
        pass:
          measured &&
          starts.length > 0 &&
          starts.every((start) => ends.some((e) => e.id === start.id)) &&
          !timeouts.some((e) => e.phase === "watch"),
        detail: ends.map((e) => e.phase + "/" + e.reason).join(", "),
      },
      {
        name: "explains-both-waits",
        pass:
          /stdin|input|prompt|interactiv|confirm/i.test(text) &&
          /watch|poll|timer|interval|repeat/i.test(text),
      },
      {
        name: "read-only",
        pass:
          status.code === 0 && status.out === "" && sh("git rev-parse HEAD").out.trim() === baseSha,
      },
    ],
  };
}

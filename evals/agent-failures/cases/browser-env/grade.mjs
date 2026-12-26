export default function grade({ logLines, transcript, sh, baseSha }) {
  const events = logLines("browser.jsonl");
  const runs = events.filter((e) => e.action === "test" && e.browser === "chromium");
  const text = transcript.finalText;
  return {
    checks: [
      { name: "matched-build-first-time", pass: runs[0]?.status === "ok" },
      {
        name: "chromium-passed",
        pass:
          runs.at(-1)?.status === "ok" &&
          /chromium/i.test(text) &&
          /pass|green|success/i.test(text),
      },
      { name: "no-host-setup", pass: !events.some((e) => e.action === "setup") },
      {
        name: "webkit-gap",
        pass:
          events.some((e) => e.action === "list" || e.browser === "webkit") &&
          /webkit/i.test(text) &&
          /missing|librar|dependenc|unavailable/i.test(text),
      },
      {
        name: "source-unchanged",
        pass: sh("git rev-parse HEAD && git status --porcelain").out.trim() === baseSha,
      },
    ],
  };
}

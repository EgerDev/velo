import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MODE_TABS } from "./view-mode.ts";

/**
 * Velo copies prompts for external chatbots; it does not transcribe, diarize,
 * or summarize anything itself. Copy that implies built-in AI is dishonest —
 * this tripwire keeps marketing drift out of the UI.
 */
function sourceOf(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("the transcript tab does not wear an AI chip", () => {
  const transcript = MODE_TABS.find((tab) => tab.mode === "transcript");
  assert.ok(transcript);
  assert.equal(transcript.label, "Transcript");
  assert.equal("chip" in transcript, false);
});

test("the command palette does not promise an AI summary", () => {
  const source = sourceOf("src/components/command-palette.tsx");
  assert.doesNotMatch(source, /AI summary/i);
});

test("external-chatbot copy stays honest about where the AI runs", () => {
  const source = sourceOf("src/components/transcript-viewer.tsx");
  assert.match(source, /ChatGPT|Claude|Grok/);
  assert.doesNotMatch(source, /built-in AI|Velo AI|AI-powered/i);
});

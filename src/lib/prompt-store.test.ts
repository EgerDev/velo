import assert from "node:assert/strict";
import { test } from "node:test";
import { renderCustomPrompt, sanitizeCustomPrompts } from "./prompt-store.ts";

test("renderCustomPrompt interpolates placeholders and appends transcript when omitted", () => {
  const explicit = renderCustomPrompt(
    { id: "1", name: "Quiz", description: "", body: "Create 5 quiz Qs for {title} by {author}:\n{transcript}" },
    { title: "Intro", author: "Prof", url: "https://youtu.be/x", transcript: "Hello world" },
  );
  assert.equal(explicit, "Create 5 quiz Qs for Intro by Prof:\nHello world");

  const implicit = renderCustomPrompt(
    { id: "2", name: "Notes", description: "", body: "Extract 3 action items." },
    { title: "Intro", author: "Prof", url: "https://youtu.be/x", transcript: "Hello world" },
  );
  assert.ok(implicit.includes("Transcript:\nHello world"));
});

test("sanitizeCustomPrompts drops malformed entries", () => {
  const clean = sanitizeCustomPrompts([
    { id: "a", name: "Flashcards", body: "Turn into Anki cards." },
    { id: "b", name: "", body: "No name" },
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].name, "Flashcards");
});

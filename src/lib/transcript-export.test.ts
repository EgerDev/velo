import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { buildTranscriptZip, serializeTranscriptFile } from "./transcript-export.ts";
import { parseLocalSubtitleFile } from "./transcript-tools.ts";
import { cuesToJson, cuesToSrt, cuesToTimestampedText, cuesToVtt } from "./transcript.ts";

const cues = parseLocalSubtitleFile("1\n00:00:01,123 --> 00:00:03,456\nHello world");
const local = { source: "local" as const, id: "local-sub", title: "Lesson", author: "Local Subtitle Import", url: "" };

test("a single download preserves the selected bytes and MIME and reads the cue text only once", () => {
  const cue = { ...cues[0], text: "A < B & C --> 日本語\nSecond line" };
  for (const [format, serialize, mime] of [
    ["txt", cuesToTimestampedText, "text/plain;charset=utf-8"],
    ["srt", cuesToSrt, "application/x-subrip;charset=utf-8"],
    ["vtt", cuesToVtt, "text/vtt;charset=utf-8"],
    ["json", cuesToJson, "application/json;charset=utf-8"],
  ] as const) {
    let reads = 0;
    const observed = { ...cue, get text() { reads++; return cue.text; } };
    assert.deepEqual(serializeTranscriptFile(format, [observed]), { content: serialize([cue]), mime });
    assert.equal(reads, 1, format);
  }
});

test("all eleven local ZIP entries omit synthetic links and preserve the selected cues", () => {
  const entries = unzipSync(buildTranscriptZip("Lesson", cues, local, []));
  assert.equal(Object.keys(entries).length, 11);
  for (const [name, bytes] of Object.entries(entries)) {
    const text = strFromU8(bytes);
    assert.doesNotMatch(text, /youtu\.be|youtube\.com|local-sub|href=/, name);
    assert.match(text, /Hello world/, name);
  }
  assert.equal(strFromU8(entries["Lesson.txt"]), "Hello world");
  assert.equal(strFromU8(entries["Lesson.vtt"]), cuesToVtt(cues));
});

test("local cues used with a remote project retain that project's timestamp links", () => {
  const remote = { source: "youtube" as const, id: "abcdefghijk", title: "Demo", author: "Dev", url: "https://youtu.be/abcdefghijk" };
  const entries = unzipSync(buildTranscriptZip("Demo", cues, remote, []));
  for (const ext of ["md", "anki.tsv", "html"]) {
    assert.match(strFromU8(entries[`Demo.${ext}`]), /https:\/\/youtu\.be\/abcdefghijk\?t=1/);
  }
});

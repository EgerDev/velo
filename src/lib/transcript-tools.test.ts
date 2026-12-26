import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analyzeTranscriptAnalytics,
  analyzeTranscriptReadability,
  autoPunctuateCues,
  autoWrapSubtitleCues,
  buildKeywordConcordance,
  chunkTranscriptForPrompts,
  cleanTranscriptCues,
  cuesToAnkiTsv,
  cuesToAss,
  cuesToAudacityLabels,
  cuesToCsv,
  cuesToLrc,
  cuesToMarkdown,
  cuesToParagraphs,
  cuesToStandaloneHtml,
  detectTranscriptSilenceGaps,
  diffTranscriptCues,
  extractTranscriptEntities,
  filterCuesAdvanced,
  findAndReplaceCues,
  formatSpeakerTurns,
  lintSubtitles,
  mergeBilingualCues,
  parseLocalSubtitleFile,
  redactTranscriptCues,
  redactTranscriptTracks,
  shiftCueTimings,
  splitHighlightSegments,
  summarizeSubtitleLint,
} from "./transcript-tools.ts";
import type { TranscriptCue } from "./transcript.ts";

const CUES: TranscriptCue[] = [
  { id: 0, start: 0, end: 3, startFormatted: "0:00", endFormatted: "0:03", text: "[Music] Um, welcome to Rust programming." },
  { id: 1, start: 3.2, end: 6.7, startFormatted: "0:03", endFormatted: "0:06", text: "Today we explore Rust ownership and borrowing." },
  { id: 2, start: 10, end: 14, startFormatted: "0:10", endFormatted: "0:14", text: "Uh, borrowing prevents data races at compile time!" },
];

test("filterCuesAdvanced supports plain, case-sensitive, regex, and reports invalid regex safely", () => {
  const plain = filterCuesAdvanced(CUES, "rust");
  assert.equal(plain.cues.length, 2);
  assert.equal(plain.matchCount, 2);

  const sensitive = filterCuesAdvanced(CUES, "rust", { caseSensitive: true });
  assert.equal(sensitive.cues.length, 0);

  const regex = filterCuesAdvanced(CUES, "borrow\\w+", { regex: true });
  assert.equal(regex.cues.length, 2);

  const invalid = filterCuesAdvanced(CUES, "[unclosed", { regex: true });
  assert.ok(invalid.error);
});

test("splitHighlightSegments highlights matched substrings", () => {
  const segs = splitHighlightSegments("Hello Rust world", "rust");
  assert.deepEqual(segs, [
    { text: "Hello ", match: false },
    { text: "Rust", match: true },
    { text: " world", match: false },
  ]);
});

test("cleanTranscriptCues strips bracket tags and fillers cleanly", () => {
  const res = cleanTranscriptCues(CUES);
  assert.equal(res.changedCount, 2);
  assert.equal(res.cues[0].text, "welcome to Rust programming.");
  assert.equal(res.cues[2].text, "borrowing prevents data races at compile time!");
});

test("findAndReplaceCues replaces across all cues and counts replacements", () => {
  const res = findAndReplaceCues(CUES, "Rust", "Zig", { caseSensitive: true });
  assert.equal(res.replacements, 2);
  assert.ok(res.cues[1].text.includes("Zig ownership"));
});

test("cuesToParagraphs, Markdown, CSV, ASS, and LRC format properly", () => {
  const paras = cuesToParagraphs(CUES, 2.5);
  assert.equal(paras.length, 2);

  const md = cuesToMarkdown(
    CUES,
    { id: "abc12345678", title: "Rust 101", author: "Dev", url: "https://www.youtube.com/watch?v=abc12345678" },
    [{ index: 0, start: 0, end: 14, startFormatted: "0:00", title: "Intro" }],
  );
  assert.ok(md.includes("## [0:00](https://youtu.be/abc12345678?t=0) Intro"));

  const csv = cuesToCsv(CUES);
  assert.ok(csv.startsWith("index,start_sec,end_sec,timestamp,text\n"));
  assert.ok(csv.includes('"[Music] Um, welcome to Rust programming."'));

  const ass = cuesToAss(CUES, "Rust 101");
  assert.ok(ass.includes("[Events]"));
  assert.ok(ass.includes("Dialogue: 0,0:00:00.00,0:00:03.00"));

  const lrc = cuesToLrc(CUES, { title: "Rust 101", author: "Dev" });
  assert.ok(lrc.includes("[00:00.00][Music]"));
  assert.ok(lrc.includes("[00:10.00]Uh,"));
});

test("analyzeTranscriptAnalytics computes WPM and top keywords", () => {
  const stats = analyzeTranscriptAnalytics(CUES);
  assert.ok(stats.words >= 15);
  assert.ok(stats.speakingRateWpm != null && stats.speakingRateWpm > 0);
  assert.ok(stats.topKeywords.some((k) => k.word === "rust" && k.count === 2));
});

test("mergeBilingualCues aligns primary and secondary cues by time overlap", () => {
  const es: TranscriptCue[] = [
    { id: 0, start: 0.1, end: 2.9, startFormatted: "0:00", endFormatted: "0:02", text: "Bienvenidos a Rust." },
    { id: 1, start: 3.3, end: 6.5, startFormatted: "0:03", endFormatted: "0:06", text: "Hoy exploramos ownership." },
  ];
  const merged = mergeBilingualCues(CUES.slice(0, 2), es);
  assert.ok(merged[0].text.includes("\nBienvenidos a Rust."));
  assert.ok(merged[1].text.includes("\nHoy exploramos ownership."));
});

test("chunkTranscriptForPrompts splits long transcripts into bounded parts", () => {
  const longText = Array.from({ length: 80 }, (_, i) => `Sentence number ${i + 1} with enough content to span multiple chunks.`).join("\n");
  const chunks = chunkTranscriptForPrompts(longText, 1000);
  assert.ok(chunks.length >= 4);
  assert.equal(chunks[0].index, 1);
  assert.equal(chunks[0].total, chunks.length);
  for (const c of chunks) {
    assert.ok(c.chars <= 1050);
  }
});

test("autoPunctuateCues, shiftCueTimings, lintSubtitles, autoWrapSubtitleCues, and formatSpeakerTurns work cleanly", () => {
  const raw: TranscriptCue[] = [
    { id: 0, start: 0, end: 2, startFormatted: "0:00", endFormatted: "0:02", text: ">> how i learned rust without losing my mind over borrow checking rules" },
    { id: 1, start: 3.5, end: 5.5, startFormatted: "0:03", endFormatted: "0:05", text: ">> i'm glad we covered this" },
  ];
  const turns = formatSpeakerTurns(raw);
  assert.equal(turns.speakerChanges, 2);
  assert.ok(turns.cues[0].text.startsWith("[Speaker 1]:"));
  assert.ok(turns.cues[1].text.startsWith("[Speaker 2]:"));

  const punct = autoPunctuateCues([
    { id: 0, start: 0, end: 2, startFormatted: "0:00", endFormatted: "0:02", text: "what do i think about this" },
    { id: 1, start: 4, end: 6, startFormatted: "0:04", endFormatted: "0:06", text: "i'm really impressed" },
  ]);
  assert.equal(punct.cues[0].text, "What do I think about this?");
  assert.equal(punct.cues[1].text, "I'm really impressed.");

  const shifted = shiftCueTimings(raw, 1500, 1);
  assert.equal(shifted[0].start, 1.5);
  assert.equal(shifted[0].startFormatted, "0:01");

  const report = lintSubtitles(raw);
  assert.equal(report.passed, false);
  assert.ok(report.longLineCount >= 1);

  const wrapped = autoWrapSubtitleCues(raw, 42);
  assert.ok(wrapped.changedCount >= 1);
  assert.ok(wrapped.cues[0].text.includes("\n"));
});

test("Anki TSV, standalone HTML, Audacity labels, and diffTranscriptCues emit expected results", () => {
  const video = { id: "abc12345678", title: "Rust 101", author: "Dev Channel", url: "https://youtu.be/abc12345678" };
  const tsv = cuesToAnkiTsv(CUES, video);
  assert.ok(tsv.includes("\t"));
  assert.ok(tsv.includes("velo Dev_Channel"));
  assert.equal(cuesToAnkiTsv(CUES, { id: video.id, title: video.title, author: video.author }), tsv);

  const html = cuesToStandaloneHtml(CUES, video);
  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes("https://youtu.be/abc12345678?t=0"));

  const labels = cuesToAudacityLabels(CUES);
  assert.ok(labels.includes("0.000000\t3.000000\t"));

  const edited = CUES.map((c, i) => (i === 0 ? { ...c, text: "Edited intro" } : c));
  const diff = diffTranscriptCues(CUES, edited, new Set([2]));
  assert.equal(diff.modifiedCount, 1);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.samples[0].after, "Edited intro");
});

test("buildKeywordConcordance, readability, silence gaps, entity extraction, redaction, and local subtitle parsing work", () => {
  const kwic = buildKeywordConcordance(CUES, "borrowing", 24);
  assert.equal(kwic.length, 2);
  assert.equal(kwic[0].match.toLowerCase(), "borrowing");

  const read = analyzeTranscriptReadability(CUES);
  assert.ok(read.fleschEase > 0 && read.fleschEase <= 100);
  assert.ok(read.gradeLevel >= 1);

  const gaps = detectTranscriptSilenceGaps(CUES, 3);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].gapSec, 3.3);

  const entityCues: TranscriptCue[] = [
    { id: 0, start: 0, end: 4, startFormatted: "0:00", endFormatted: "0:04", text: "NVIDIA grew revenue by 94% to $35 billion using CUDA APIs?" },
    { id: 1, start: 4, end: 8, startFormatted: "0:04", endFormatted: "0:08", text: "Contact ops@example.com or 415-555-0199 at https://example.org for CUDA info." },
  ];
  const entities = extractTranscriptEntities(entityCues);
  assert.ok(entities.acronyms.some((a) => a.term === "CUDA" && a.count === 2));
  assert.ok(entities.stats.some((s) => s.value === "94%"));
  assert.equal(entities.questions.length, 1);

  const redacted = redactTranscriptCues(entityCues, { emails: true, phones: true, urls: true, customWords: ["CUDA"] });
  assert.ok(redacted.redactionCount >= 4);
  assert.ok(!redacted.cues[1].text.includes("ops@example.com"));
  assert.ok(!redacted.cues[1].text.includes("415-555-0199"));

  const srt = "1\n00:00:01,000 --> 00:00:03,500\nHello local world\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line";
  const parsedSrt = parseLocalSubtitleFile(srt);
  assert.equal(parsedSrt.length, 2);
  assert.equal(parsedSrt[0].start, 1);

  const lrc = "[00:05.00]First verse\n[00:12.50]Second verse";
  const parsedLrc = parseLocalSubtitleFile(lrc);
  assert.equal(parsedLrc.length, 2);
  assert.equal(parsedLrc[0].end, 12.5);
});

test("bilingual alignment matches an exhaustive scan for ties, boundary gaps, overlaps and reordered tracks", () => {
  const track = (times: number[][], prefix: string) => times.map(([start, end], id) => ({
    ...CUES[0], id, start, end, text: prefix + id,
  }));
  const primary = track([[0, 1], [4, 5], [8, 10], [20, 21], [2, 3], [4, 4.5]], "p");
  const secondary = track([[0, 1], [2, 3], [6, 7], [10.5, 20], [18, 18.5], [24, 25]], "s");
  for (const alternatives of [secondary, [...secondary].reverse(), [...secondary, ...secondary]]) {
    const expected = primary.map((cue) => {
      const distance = (alt: TranscriptCue) => Math.abs((cue.start + cue.end) / 2 - (alt.start + alt.end) / 2);
      const best = alternatives
        .filter((alt) => distance(alt) <= 2 || (alt.start <= cue.end + 0.5 && alt.end + 0.5 >= cue.start))
        .sort((a, b) => distance(a) - distance(b))[0];
      return best ? { ...cue, text: cue.text + "\n" + best.text } : cue;
    });
    assert.deepEqual(mergeBilingualCues(primary, alternatives), expected);
  }
});

test("Markdown chapters preserve boundary inclusivity, empty intervals, and input order", () => {
  const video = { id: "abc12345678", title: "Demo", author: "Author", url: "url" };
  const chapters = [3.2, 3.2, 7, 10].map((start, index) => ({
    start, index, end: 14, startFormatted: String(start), title: "Section " + index,
  }));
  const md = cuesToMarkdown(CUES, video, chapters);
  assert.ok(!md.includes(CUES[0].text));
  assert.deepEqual(md.match(/Section \d/g), ["Section 1", "Section 3"]);
  assert.equal(cuesToMarkdown([...CUES].reverse(), video, chapters), md);
  const reordered = cuesToMarkdown(CUES, video, [chapters[3], chapters[0]]);
  assert.deepEqual(reordered.match(/Section \d/g), ["Section 0"]);
  assert.ok(reordered.indexOf(CUES[1].text) < reordered.indexOf(CUES[2].text));
});

test("subtitle summary preserves every issue count without retaining details", () => {
  const cues = [{ ...CUES[0], text: "   a \t b\nc\n  d ", end: 4 }, CUES[1]];
  const opts = { maxCps: 1, maxLineChars: 4, maxLines: 2 };
  const { issues, ...counts } = lintSubtitles(cues, opts);
  assert.deepEqual(issues.map(i => i.kind), ["cps", "line-count", "line-length", "overlap", "cps", "line-length"]);
  assert.equal(issues[0].detail, "1.8 chars/s (> 1)");
  assert.deepEqual(summarizeSubtitleLint(cues, opts), { ...counts, issueCount: issues.length });
  assert.equal(summarizeSubtitleLint([]).passed, true);
});

test("redact both subtitle tracks before all export formats, including prompts and NLE", async () => {
  const { AI_PROMPT_TEMPLATES, cuesToJson, cuesToPlainText, cuesToSrt, cuesToTimestampedText, cuesToVtt } = await import("./transcript.ts");
  const { exportNLETimeline } = await import("./nle-export.ts");
  const { renderCustomPrompt } = await import("./prompt-store.ts");
  const video = { id: "abcdefghijk", author: "Test", title: "Demo", url: "https://youtu.be/abcdefghijk" };
  const raw = "synthetic@example.test";
  const base = [{ ...CUES[0], text: "Primary " + raw }];
  const alt = [{ ...CUES[0], text: "Secondary " + raw }];
  const { primary, translation, total } = redactTranscriptTracks(base, alt, { emails: true });
  assert.equal(total, 2);
  assert.equal(primary.redactionCount, 1);
  assert.equal(translation.redactionCount, 1);
  const cues = mergeBilingualCues(primary.cues, translation.cues);
  assert.equal(cues[0].text, "Primary [REDACTED]\nSecondary [REDACTED]");
  const text = cuesToPlainText(cues);
  const outputs = [
    text, cuesToTimestampedText(cues), cuesToSrt(cues), cuesToVtt(cues), cuesToJson(cues),
    cuesToCsv(cues), cuesToAnkiTsv(cues, video), cuesToStandaloneHtml(cues, video), cuesToMarkdown(cues, video),
    cuesToLrc(cues, video), cuesToAss(cues), cuesToAudacityLabels(cues),
    ...AI_PROMPT_TEMPLATES.map((template) => template.prompt(video.title, text)),
    renderCustomPrompt({ id: "1", name: "A", description: "", body: "{transcript}" }, { ...video, transcript: text }),
    ...(["davinci", "premiere", "audacity", "fcpxml"] as const).map((format) => exportNLETimeline(format, cues).content),
  ];
  for (const output of outputs) assert.ok(!output.includes(raw));
  assert.equal(mergeBilingualCues(base, alt)[0].text, "Primary " + raw + "\nSecondary " + raw);
});

test("local timestamps remain readable without links in paragraphs, chapters and both Anki layouts", () => {
  const local = { source: "local" as const, id: "local-sub", title: "Demo", author: "Local Subtitle Import", url: "" };
  const cues = [CUES[0], { ...CUES[2], text: "Front\nTranslation" }];
  const md = cuesToMarkdown(cues, local);
  const chapters = cuesToMarkdown(cues, local, [{ index: 0, start: 0, end: 14, startFormatted: "0:00", title: "Intro" }]);
  const html = cuesToStandaloneHtml(cues, local);
  const anki = cuesToAnkiTsv(cues, local);
  for (const content of [md, chapters, html, anki]) assert.doesNotMatch(content, /https?:|href=|local-sub/);
  assert.ok(md.includes("**0:00**"));
  assert.ok(chapters.includes("## 0:00 Intro"));
  assert.ok(html.includes('<span class="ts">0:00</span>'));
  assert.ok(anki.includes("Demo — Local Subtitle Import @ 0:00\t"));
  assert.ok(anki.includes("Translation (Demo @ 0:10)"));
});

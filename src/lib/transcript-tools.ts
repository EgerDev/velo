import type { Chapter } from "./chapters.ts";
import type { TranscriptCue } from "./transcript.ts";

export type SearchOptions = {
  regex?: boolean;
  caseSensitive?: boolean;
};

export type HighlightSegment = {
  text: string;
  match: boolean;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function compileSearchMatcher(
  query: string,
  opts: SearchOptions = {},
): { regex: RegExp | null; error: string | null } {
  const trimmed = query.trim();
  if (!trimmed) return { regex: null, error: null };
  const flags = opts.caseSensitive ? "g" : "gi";
  try {
    const pattern = opts.regex ? trimmed : escapeRegExp(trimmed);
    return { regex: new RegExp(pattern, flags), error: null };
  } catch (err) {
    return { regex: null, error: err instanceof Error ? err.message : "Invalid regex" };
  }
}

export function filterCuesAdvanced(
  cues: TranscriptCue[],
  query: string,
  opts: SearchOptions = {},
): { cues: TranscriptCue[]; matchCount: number; error: string | null } {
  const { regex, error } = compileSearchMatcher(query, opts);
  if (error) return { cues: [], matchCount: 0, error };
  if (!regex) return { cues, matchCount: 0, error: null };

  const out: TranscriptCue[] = [];
  let matchCount = 0;
  for (const cue of cues) {
    regex.lastIndex = 0;
    const matches = cue.text.match(regex);
    if (matches && matches.length > 0) {
      out.push(cue);
      matchCount += matches.length;
    }
  }
  return { cues: out, matchCount, error: null };
}

export function splitHighlightSegments(
  text: string,
  query: string,
  opts: SearchOptions = {},
): HighlightSegment[] {
  const { regex } = compileSearchMatcher(query, opts);
  if (!regex || !text) return [{ text, match: false }];

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = regex.exec(text)) !== null && guard++ < 500) {
    if (m[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    if (m.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, m.index), match: false });
    }
    segments.push({ text: m[0], match: true });
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false });
  }
  return segments.length ? segments : [{ text, match: false }];
}

const BRACKET_TAG_RE = /\[[^\]]{1,40}\]|\((?:music|applause|laughter|cheering|silence|inaudible|sighs?|groans?)[^)]*\)/gi;
const FILLER_WORD_RE = /\b(?:u+m+|u+h+|e+r+m*|h+m+m*|a+h+)\b[,.!?]?/gi;

/** Clean non-speech bracket tags (`[Music]`, `[Applause]`) and verbal fillers (`um`, `uh`, `hmm`). */
export function cleanTranscriptCues(
  cues: TranscriptCue[],
  opts: { stripBracketTags?: boolean; stripFillers?: boolean } = {},
): { cues: TranscriptCue[]; changedCount: number } {
  const stripBrackets = opts.stripBracketTags ?? true;
  const stripFillers = opts.stripFillers ?? true;
  let changedCount = 0;
  const cleaned: TranscriptCue[] = [];

  for (const cue of cues) {
    let next = cue.text;
    if (stripBrackets) next = next.replace(BRACKET_TAG_RE, " ");
    if (stripFillers) next = next.replace(FILLER_WORD_RE, " ");
    next = next.replace(/\s+([,.;!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
    if (next !== cue.text) changedCount += 1;
    if (next.length > 0) {
      cleaned.push(next === cue.text ? cue : { ...cue, text: next });
    }
  }
  return { cues: cleaned, changedCount };
}

/** Batch Find & Replace across all transcript cues. */
export function findAndReplaceCues(
  cues: TranscriptCue[],
  find: string,
  replace: string,
  opts: SearchOptions = {},
): { cues: TranscriptCue[]; replacements: number; error: string | null } {
  const { regex, error } = compileSearchMatcher(find, opts);
  if (error) return { cues, replacements: 0, error };
  if (!regex) return { cues, replacements: 0, error: null };

  let replacements = 0;
  const updated = cues.map((cue) => {
    regex.lastIndex = 0;
    const hits = cue.text.match(regex);
    if (!hits || hits.length === 0) return cue;
    replacements += hits.length;
    regex.lastIndex = 0;
    return { ...cue, text: cue.text.replace(regex, replace) };
  });
  return { cues: updated, replacements, error: null };
}

/** Group cues into readable paragraphs by pause duration or sentence endings. */
export function cuesToParagraphs(cues: TranscriptCue[], gapSec = 2.5): Array<{ start: number; startFormatted: string; text: string }> {
  if (!cues.length) return [];
  const paragraphs: Array<{ start: number; startFormatted: string; text: string }> = [];
  let bucket: string[] = [];
  let start = cues[0].start;
  let startFormatted = cues[0].startFormatted;

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const prev = i > 0 ? cues[i - 1] : null;
    const gap = prev ? cue.start - prev.end : 0;
    const prevEndedSentence = prev ? /[.!?]["']?$/.test(prev.text.trim()) : false;
    const shouldBreak = bucket.length > 0 && (gap >= gapSec || (bucket.length >= 5 && prevEndedSentence));

    if (shouldBreak) {
      paragraphs.push({ start, startFormatted, text: bucket.join(" ") });
      bucket = [];
      start = cue.start;
      startFormatted = cue.startFormatted;
    }
    bucket.push(cue.text.trim());
  }
  if (bucket.length) {
    paragraphs.push({ start, startFormatted, text: bucket.join(" ") });
  }
  return paragraphs;
}

type ExportVideo = {
  title: string;
  author: string;
  id: string;
  url: string;
  source?: "local" | "youtube";
};

// Studio always tags its source. Older Anki callers supplied just the video ID.
export type TranscriptSource = Required<ExportVideo>;
type AnkiVideo = Omit<ExportVideo, "url"> & { url?: string };

function isLocal(video: AnkiVideo) {
  return video.source === "local" || video.url === "" || !/^[\w-]{11}$/.test(video.id);
}

function timestampUrl(video: AnkiVideo, start: number): string | null {
  if (isLocal(video)) return null;
  return `https://youtu.be/${video.id}?t=${Math.floor(start)}`;
}

/** Export transcript as readable Markdown, grouped by chapters when available. */
export function cuesToMarkdown(
  cues: TranscriptCue[],
  video: ExportVideo,
  chapters: Chapter[] = [],
): string {
  const lines = [`# ${video.title}`, ""];
  if (isLocal(video)) {
    lines.push(`- **Source:** ${video.author}`, "");
  } else {
    lines.push(`- **Channel:** ${video.author}`, `- **Source:** ${video.url}`, "");
  }

  function timestamp({ start, startFormatted }: { start: number; startFormatted: string }) {
    const url = timestampUrl(video, start);
    return url ? `[${startFormatted}](${url})` : startFormatted;
  }

  if (chapters.length > 0) {
    // A chapter boundary partitions ordered cues. Preserve the original
    // filtering semantics for out-of-order tracks or chapter lists.
    const ordered = cues.every((cue, i) => Number.isFinite(cue.start) && (!i || cue.start >= cues[i - 1].start))
      && chapters.every((ch, i) => Number.isFinite(ch.start) && (!i || ch.start >= chapters[i - 1].start));
    let cursor = 0;
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i];
      const nextStart = chapters[i + 1]?.start ?? Infinity;
      let chapterCues: TranscriptCue[];
      if (ordered) {
        while (cursor < cues.length && cues[cursor].start < ch.start) cursor++;
        const from = cursor;
        while (cursor < cues.length && cues[cursor].start < nextStart) cursor++;
        chapterCues = cues.slice(from, cursor);
      } else {
        chapterCues = cues.filter((c) => c.start >= ch.start && c.start < nextStart);
      }
      if (!chapterCues.length) continue;
      lines.push(`## ${timestamp(ch)} ${ch.title}`, "");
      for (const p of cuesToParagraphs(chapterCues)) {
        lines.push(p.text, "");
      }
    }
    return lines.join("\n").trim() + "\n";
  }

  for (const p of cuesToParagraphs(cues)) {
    lines.push(`**${timestamp(p)}** ${p.text}`, "");
  }
  return lines.join("\n").trim() + "\n";
}

function csvCell(value: string | number): string {
  const str = String(value);
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/** Export transcript as RFC-4180 CSV (`index,start_sec,end_sec,timestamp,text`). */
export function cuesToCsv(cues: TranscriptCue[]): string {
  const rows = ["index,start_sec,end_sec,timestamp,text"];
  cues.forEach((cue, idx) => {
    rows.push(
      [
        idx + 1,
        cue.start.toFixed(3),
        cue.end.toFixed(3),
        cue.startFormatted,
        cue.text,
      ]
        .map(csvCell)
        .join(","),
    );
  });
  return rows.join("\n") + "\n";
}

function formatAssTime(sec: number): string {
  const totalCs = Math.max(0, Math.round(sec * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/** Export transcript as Advanced SubStation Alpha (`.ass`) subtitle script. */
export function cuesToAss(cues: TranscriptCue[], title = "Transcript"): string {
  const header = [
    "[Script Info]",
    `Title: ${title.replace(/\r?\n/g, " ")}`,
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Arial,52,&H00FFFFFF,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2.5,1,2,40,40,42,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const events = cues.map((cue) => {
    const text = cue.text.replace(/\r?\n/g, "\\N");
    const end = Math.max(cue.start + 0.2, cue.end);
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(end)},Default,,0,0,0,,${text}`;
  });
  return [...header, ...events].join("\n") + "\n";
}

function formatLrcTime(sec: number): string {
  const totalCs = Math.max(0, Math.round(sec * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/** Export transcript as synchronized `.lrc` lyrics file. */
export function cuesToLrc(cues: TranscriptCue[], video: { title: string; author: string }): string {
  const lines = [
    `[ti:${video.title.replace(/[\r\n\]]/g, " ")}]`,
    `[ar:${video.author.replace(/[\r\n\]]/g, " ")}]`,
    "[by:Velo]",
    "",
  ];
  for (const cue of cues) {
    lines.push(`[${formatLrcTime(cue.start)}]${cue.text.replace(/\r?\n/g, " ")}`);
  }
  return lines.join("\n") + "\n";
}

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "you", "your", "from", "have", "are", "was", "were",
  "been", "they", "them", "their", "what", "when", "where", "which", "who", "will", "would", "could",
  "should", "about", "there", "here", "just", "like", "know", "really", "very", "more", "some", "into",
  "than", "then", "also", "only", "over", "such", "make", "made", "going", "actually", "because", "through",
  "think", "thing", "things", "people", "right", "well", "yeah", "okay", "dont", "cant", "wont", "its",
  "not", "but", "all", "can", "had", "has", "out", "one", "two", "get", "got", "how", "why", "our", "his", "her",
]);

export type TranscriptAnalytics = {
  words: number;
  uniqueWords: number;
  speakingRateWpm: number | null;
  spanSeconds: number;
  topKeywords: Array<{ word: string; count: number }>;
};

/** Compute speaking pace (WPM), vocabulary richness, and top keywords. */
export function analyzeTranscriptAnalytics(cues: TranscriptCue[]): TranscriptAnalytics {
  if (!cues.length) {
    return { words: 0, uniqueWords: 0, speakingRateWpm: null, spanSeconds: 0, topKeywords: [] };
  }
  const counts = new Map<string, number>();
  const unique = new Set<string>();
  let totalWords = 0;

  for (const cue of cues) {
    const tokens = cue.text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    for (const raw of tokens) {
      const word = raw.replace(/^'+|'+$/g, "");
      if (!word) continue;
      totalWords += 1;
      unique.add(word);
      if (word.length >= 4 && !STOP_WORDS.has(word) && !/^\d+$/.test(word)) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
  }

  const first = cues[0].start;
  const last = cues[cues.length - 1];
  const spanSeconds = Math.max(0, last.end - first);
  const speakingRateWpm = spanSeconds >= 10 ? Math.round((totalWords / spanSeconds) * 60) : null;
  const topKeywords = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15)
    .map(([word, count]) => ({ word, count }));

  return {
    words: totalWords,
    uniqueWords: unique.size,
    speakingRateWpm,
    spanSeconds: Math.round(spanSeconds),
    topKeywords,
  };
}

/** Merge two language tracks by closest timestamp overlap into dual-line bilingual cues. */
export function mergeBilingualCues(primary: TranscriptCue[], secondary: TranscriptCue[]): TranscriptCue[] {
  if (!secondary.length) return primary;
  // Starts bound all later midpoints, even for overlapping/nested cues.
  // Scan in input order so equally close translations still prefer the first.
  const ordered = secondary.every((alt, i) =>
    alt.end >= alt.start && (!i || alt.start >= secondary[i - 1].start));
  let first = 0;
  return primary.map((cue, index) => {
    // An edit can move a cue earlier, making discarded candidates eligible again.
    if (index && (cue.start < primary[index - 1].start || cue.end < primary[index - 1].end)) first = 0;
    const cueMid = (cue.start + cue.end) / 2;
    let best: TranscriptCue | null = null;
    let bestDist = Infinity;
    for (let i = first; i < secondary.length; i++) {
      const alt = secondary[i];
      if (ordered && alt.start > cue.end + 0.5 && alt.start - cueMid > 2) break;
      const altMid = (alt.start + alt.end) / 2;
      if (i === first && alt.end + 0.5 < cue.start && cueMid - altMid > 2) {
        first++;
        continue;
      }
      const overlaps = alt.start <= cue.end + 0.5 && alt.end + 0.5 >= cue.start;
      const dist = Math.abs(altMid - cueMid);
      if ((overlaps || dist <= 2.0) && dist < bestDist) {
        best = alt;
        bestDist = dist;
      }
    }
    if (!best || best.text.trim() === cue.text.trim()) return cue;
    return {
      ...cue,
      text: `${cue.text.trim()}\n${best.text.trim()}`,
    };
  });
}

export type TranscriptChunk = {
  index: number;
  total: number;
  text: string;
  chars: number;
  approxTokens: number;
};

/** Split long transcripts on line/sentence boundaries for external chatbot context windows. */
export function chunkTranscriptForPrompts(text: string, maxChars = 12000): TranscriptChunk[] {
  const clean = text.trim();
  if (!clean) return [];
  const cap = Math.max(500, maxChars);
  if (clean.length <= cap) {
    return [{ index: 1, total: 1, text: clean, chars: clean.length, approxTokens: Math.ceil(clean.length / 4) }];
  }

  const rawChunks: string[] = [];
  let cursor = 0;
  while (cursor < clean.length) {
    let end = Math.min(clean.length, cursor + cap);
    if (end < clean.length) {
      const nl = clean.lastIndexOf("\n", end);
      const dot = clean.lastIndexOf(". ", end);
      const splitAt = Math.max(nl, dot > cursor + cap * 0.5 ? dot + 1 : -1);
      if (splitAt > cursor + Math.floor(cap * 0.4)) {
        end = splitAt;
      }
    }
    const piece = clean.slice(cursor, end).trim();
    if (piece) rawChunks.push(piece);
    cursor = end;
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor += 1;
  }

  return rawChunks.map((chunk, i) => ({
    index: i + 1,
    total: rawChunks.length,
    text: chunk,
    chars: chunk.length,
    approxTokens: Math.ceil(chunk.length / 4),
  }));
}

function formatCueClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

const QUESTION_START_RE = /^(?:who|what|where|when|why|how|is|are|was|were|do|does|did|can|could|would|should|will)\b/i;

/** Auto-punctuate & sentence-capitalize raw YouTube ASR captions using pause gaps and grammar heuristics. */
export function autoPunctuateCues(cues: TranscriptCue[]): { cues: TranscriptCue[]; changedCount: number } {
  let changedCount = 0;
  let capitalizeNext = true;

  const out = cues.map((cue, idx) => {
    const nextCue = cues[idx + 1] ?? null;
    const pauseAfter = nextCue ? nextCue.start - cue.end : 3;
    let text = cue.text.replace(/\s+/g, " ").trim();
    if (!text) return cue;

    // Capitalize standalone "i" and contractions like "i'm", "i've", "i'll", "i'd"
    text = text.replace(/\bi(?=(?:'(?:m|ve|ll|d))?\b)/g, "I");

    if (capitalizeNext) {
      text = text.replace(/^([a-z])/, (m) => m.toUpperCase());
      capitalizeNext = false;
    }

    const endsWithPunct = /[.!?…]["')\]]?$/.test(text);
    if (!endsWithPunct && (pauseAfter >= 1.1 || !nextCue)) {
      text += QUESTION_START_RE.test(text) ? "?" : ".";
      capitalizeNext = true;
    } else if (endsWithPunct) {
      capitalizeNext = true;
    }

    if (text !== cue.text) changedCount += 1;
    return text === cue.text ? cue : { ...cue, text };
  });

  return { cues: out, changedCount };
}

/** Shift subtitle cue timings by +/- milliseconds and/or scale by FPS ratio (e.g. 23.976/25). */
export function shiftCueTimings(
  cues: TranscriptCue[],
  offsetMs: number,
  rateScale = 1,
): TranscriptCue[] {
  const offsetSec = offsetMs / 1000;
  const scale = Number.isFinite(rateScale) && rateScale > 0 ? rateScale : 1;
  return cues.map((cue) => {
    const dur = Math.max(0.1, (cue.end - cue.start) * scale);
    const start = Math.max(0, Math.round((cue.start * scale + offsetSec) * 1000) / 1000);
    const end = Math.round((start + dur) * 1000) / 1000;
    return {
      ...cue,
      start,
      end,
      startFormatted: formatCueClock(start),
    };
  });
}

export type SubtitleLintIssue = {
  cueId: number;
  startFormatted: string;
  kind: "cps" | "line-length" | "line-count" | "overlap";
  detail: string;
};

export type SubtitleLintReport = {
  issues: SubtitleLintIssue[];
  highCpsCount: number;
  longLineCount: number;
  overlapCount: number;
  passed: boolean;
};

type LintOptions = { maxCps?: number; maxLineChars?: number; maxLines?: number };

/** Lint captions against Netflix / broadcast standards (<=20 CPS, <=42 chars/line, <=2 lines, no overlaps). */
export function lintSubtitles(cues: TranscriptCue[], opts: LintOptions = {}): SubtitleLintReport {
  const issues: SubtitleLintIssue[] = [];
  const { highCpsCount, longLineCount, overlapCount, passed } = scanSubtitles(cues, opts, issues);
  return { issues, highCpsCount, longLineCount, overlapCount, passed };
}

/** The editor only displays counts. Avoid allocating a diagnostic string and object per issue. */
export function summarizeSubtitleLint(cues: TranscriptCue[], opts: LintOptions = {}) {
  return scanSubtitles(cues, opts);
}

function scanSubtitles(cues: TranscriptCue[], opts: LintOptions, issues?: SubtitleLintIssue[]) {
  const maxCps = opts.maxCps ?? 20;
  const maxLineChars = opts.maxLineChars ?? 42;
  const maxLines = opts.maxLines ?? 2;
  let issueCount = 0;
  let highCpsCount = 0;
  let longLineCount = 0;
  let overlapCount = 0;

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const dur = Math.max(0.1, cue.end - cue.start);
    // Only length matters here. Single whitespace characters already occupy one unit.
    const chars = cue.text.trim().replace(/\s{2,}/g, " ").length;
    const cps = chars / dur;
    if (cps > maxCps) {
      highCpsCount += 1;
      issueCount++;
      issues?.push({
        cueId: cue.id,
        startFormatted: cue.startFormatted,
        kind: "cps",
        detail: `${cps.toFixed(1)} chars/s (> ${maxCps})`,
      });
    }

    const lines = cue.text.includes("\n") ? cue.text.split("\n") : null;
    const lineCount = lines?.length ?? 1;
    if (lineCount > maxLines) {
      issueCount++;
      issues?.push({
        cueId: cue.id,
        startFormatted: cue.startFormatted,
        kind: "line-count",
        detail: `${lineCount} lines (> ${maxLines})`,
      });
    }
    const longest = lines ? lines.reduce((max, line) => Math.max(max, line.length), 0) : cue.text.length;
    if (longest > maxLineChars) {
      longLineCount += 1;
      issueCount++;
      issues?.push({
        cueId: cue.id,
        startFormatted: cue.startFormatted,
        kind: "line-length",
        detail: `${longest} chars on one line (> ${maxLineChars})`,
      });
    }

    const next = cues[i + 1];
    if (next && cue.end > next.start + 0.01) {
      overlapCount += 1;
      issueCount++;
      issues?.push({
        cueId: cue.id,
        startFormatted: cue.startFormatted,
        kind: "overlap",
        detail: `Overlaps next cue by ${(cue.end - next.start).toFixed(2)}s`,
      });
    }
  }

  return {
    issueCount,
    highCpsCount,
    longLineCount,
    overlapCount,
    passed: issueCount === 0,
  };
}

/** Auto-wrap subtitle cues to balanced <= maxLineChars lines (up to 2 lines) and fix timestamp overlaps. */
export function autoWrapSubtitleCues(cues: TranscriptCue[], maxLineChars = 42): { cues: TranscriptCue[]; changedCount: number } {
  let changedCount = 0;
  const wrapped = cues.map((cue, idx) => {
    const flat = cue.text.replace(/\s+/g, " ").trim();
    let nextText = flat;
    if (flat.length > maxLineChars) {
      const words = flat.split(" ");
      const mid = Math.ceil(flat.length / 2);
      let line1 = "";
      let splitIdx = words.length;
      for (let i = 0; i < words.length; i++) {
        const candidate = line1 ? `${line1} ${words[i]}` : words[i];
        if (candidate.length <= maxLineChars && (candidate.length <= mid + 6 || !line1)) {
          line1 = candidate;
          splitIdx = i + 1;
        } else {
          break;
        }
      }
      const line2 = words.slice(splitIdx).join(" ");
      nextText = line2 ? `${line1}\n${line2}` : line1;
    }

    const nextCue = cues[idx + 1];
    const nextEnd = nextCue && cue.end > nextCue.start ? Math.max(cue.start + 0.2, Math.round((nextCue.start - 0.02) * 1000) / 1000) : cue.end;
    if (nextText !== cue.text || nextEnd !== cue.end) changedCount += 1;
    return nextText === cue.text && nextEnd === cue.end ? cue : { ...cue, text: nextText, end: nextEnd };
  });
  return { cues: wrapped, changedCount };
}

/** Format YouTube speaker-change markers (`>>`, `- `) into crisp numbered speaker turns. */
export function formatSpeakerTurns(cues: TranscriptCue[]): { cues: TranscriptCue[]; speakerChanges: number } {
  let speakerIndex = 0;
  let speakerChanges = 0;
  const out = cues.map((cue) => {
    const trimmed = cue.text.trim();
    if (/^(?:>>+|—|-)\s+/.test(trimmed)) {
      speakerIndex = speakerIndex === 1 ? 2 : 1;
      speakerChanges += 1;
      const body = trimmed.replace(/^(?:>>+|—|-)\s+/, "");
      return { ...cue, text: `[Speaker ${speakerIndex}]: ${body}` };
    }
    return cue;
  });
  return { cues: out, speakerChanges };
}

/** Export transcript cues as Anki-ready tab-separated flashcards (`Front\tBack\tTags`). */
export function cuesToAnkiTsv(cues: TranscriptCue[], video: AnkiVideo): string {
  const tag = video.author.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "youtube";
  const rows: string[] = [];
  for (const cue of cues) {
    const lines = cue.text.split("\n").map((l) => l.replace(/\t/g, " ").trim()).filter(Boolean);
    if (!lines.length) continue;
    const front = lines[0];
    const url = timestampUrl(video, cue.start);
    const back = lines.length > 1
      ? `${lines.slice(1).join(" / ")} (${video.title} @ ${cue.startFormatted}${url ? ` — ${url}` : ""})`
      : `${video.title} — ${video.author} @ ${cue.startFormatted}${url ? ` (${url})` : ""}`;
    rows.push(`${front}\t${back}\tvelo ${tag}`);
  }
  return rows.join("\n") + "\n";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Export transcript as a clean standalone print-ready HTML document with clickable deep-link timestamps. */
export function cuesToStandaloneHtml(
  cues: TranscriptCue[],
  video: ExportVideo,
): string {
  const paras = cuesToParagraphs(cues);
  const sourceLink = isLocal(video)
    ? ""
    : ` · <a href="${escapeHtml(video.url)}">${escapeHtml(video.url)}</a>`;
  const body = paras
    .map((p) => {
      const url = timestampUrl(video, p.start);
      const label = escapeHtml(p.startFormatted);
      const timestamp = url
        ? `<a class="ts" href="${escapeHtml(url)}">${label}</a>`
        : `<span class="ts">${label}</span>`;
      return `<p>${timestamp} ${escapeHtml(p.text)}</p>`;
    })
    .join("\n    ");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(video.title)} — Transcript</title>
  <style>
    body{font:16px/1.65 system-ui,-apple-system,sans-serif;max-width:740px;margin:2.5rem auto;padding:0 1.25rem;color:#111827;background:#fff}
    h1{font-size:1.5rem;margin:0 0 .25rem}
    .meta{color:#6b7280;font-size:.875rem;margin-bottom:2rem}
    .ts{font:600 .8rem ui-monospace,monospace;color:#dc2626;text-decoration:none;background:#fef2f2;padding:2px 6px;border-radius:4px;margin-right:.4rem}
    @media print{body{margin:0}}
  </style>
</head>
<body>
  <h1>${escapeHtml(video.title)}</h1>
  <div class="meta">${escapeHtml(video.author)}${sourceLink}</div>
  <main>
    ${body}
  </main>
</body>
</html>
`;
}

/** Export transcript cues as Audacity tab-delimited labels (`start\tend\tlabel`). */
export function cuesToAudacityLabels(cues: TranscriptCue[]): string {
  return (
    cues
      .map((c) => `${c.start.toFixed(6)}\t${Math.max(c.start + 0.1, c.end).toFixed(6)}\t${c.text.replace(/[\r\n\t]+/g, " ").trim()}`)
      .join("\n") + "\n"
  );
}

export type TranscriptDiffSummary = {
  modifiedCount: number;
  removedCount: number;
  samples: Array<{ cueId: number; startFormatted: string; before: string; after: string }>;
};

/** Summarize edits made between the original fetched cues and the current working transcript. */
export function diffTranscriptCues(
  original: TranscriptCue[],
  current: TranscriptCue[],
  deletedIds: Set<number>,
): TranscriptDiffSummary {
  const byId = new Map(current.map((c) => [c.id, c]));
  const samples: TranscriptDiffSummary["samples"] = [];
  let modifiedCount = 0;
  let removedCount = 0;

  for (const orig of original) {
    const cur = byId.get(orig.id);
    if (!cur || deletedIds.has(orig.id)) {
      removedCount += 1;
      continue;
    }
    if (cur.text !== orig.text || Math.abs(cur.start - orig.start) >= 0.01) {
      modifiedCount += 1;
      if (samples.length < 15) {
        samples.push({
          cueId: orig.id,
          startFormatted: cur.startFormatted,
          before: orig.text,
          after: cur.text,
        });
      }
    }
  }
  return { modifiedCount, removedCount, samples };
}

export type ConcordanceHit = {
  cueId: number;
  start: number;
  startFormatted: string;
  left: string;
  match: string;
  right: string;
};

/** Build Keyword-in-Context (KWIC) concordance lines across all cues for research/indexing. */
export function buildKeywordConcordance(
  cues: TranscriptCue[],
  keyword: string,
  windowChars = 36,
  maxHits = 60,
): ConcordanceHit[] {
  const q = keyword.trim();
  if (!q) return [];
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(escaped, "gi");
  const hits: ConcordanceHit[] = [];

  for (const cue of cues) {
    const flat = cue.text.replace(/\s+/g, " ").trim();
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(flat)) !== null) {
      const idx = m.index;
      const end = idx + m[0].length;
      const rawLeft = flat.slice(Math.max(0, idx - windowChars), idx);
      const rawRight = flat.slice(end, Math.min(flat.length, end + windowChars));
      hits.push({
        cueId: cue.id,
        start: cue.start,
        startFormatted: cue.startFormatted,
        left: (idx > windowChars ? "…" : "") + rawLeft,
        match: m[0],
        right: rawRight + (end + windowChars < flat.length ? "…" : ""),
      });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}

export type ReadabilityReport = {
  fleschEase: number;
  gradeLevel: number;
  label: string;
  avgWordsPerSentence: number;
  lexicalDiversityPct: number;
  sentenceCount: number;
};

function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (clean.length <= 3) return clean.length ? 1 : 0;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

/** Compute Flesch Reading Ease, Flesch-Kincaid grade level & lexical diversity for a transcript. */
export function analyzeTranscriptReadability(cues: TranscriptCue[]): ReadabilityReport {
  const joined = cues.map((c) => c.text.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
  const words = joined.match(/[a-zA-Z0-9']+/g) ?? [];
  if (words.length === 0) {
    return { fleschEase: 0, gradeLevel: 0, label: "N/A", avgWordsPerSentence: 0, lexicalDiversityPct: 0, sentenceCount: 0 };
  }
  const sentenceSplits = joined.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 2);
  const sentenceCount = Math.max(1, sentenceSplits.length || Math.ceil(words.length / 16));
  let syllables = 0;
  const unique = new Set<string>();
  for (const w of words) {
    syllables += countSyllables(w);
    unique.add(w.toLowerCase());
  }
  const wps = words.length / sentenceCount;
  const spw = syllables / words.length;
  const fleschEase = Math.max(0, Math.min(100, Math.round(206.835 - 1.015 * wps - 84.6 * spw)));
  const gradeLevel = Math.max(1, Math.min(18, Math.round((0.39 * wps + 11.8 * spw - 15.59) * 10) / 10));
  const label =
    fleschEase >= 70
      ? "Conversational / Easy"
      : fleschEase >= 55
        ? "Plain English"
        : fleschEase >= 35
          ? "College / Technical"
          : "Dense / Academic";
  return {
    fleschEase,
    gradeLevel,
    label,
    avgWordsPerSentence: Math.round(wps * 10) / 10,
    lexicalDiversityPct: Math.round((unique.size / words.length) * 100),
    sentenceCount,
  };
}

export type SilenceGap = {
  afterCueId: number;
  startSec: number;
  endSec: number;
  gapSec: number;
  startFormatted: string;
};

/** Detect long silence / dead-air pauses between consecutive transcript cues. */
export function detectTranscriptSilenceGaps(cues: TranscriptCue[], minGapSec = 3): SilenceGap[] {
  const minGap = Math.max(0.5, minGapSec);
  const gaps: SilenceGap[] = [];
  for (let i = 0; i < cues.length - 1; i++) {
    const cur = cues[i];
    const next = cues[i + 1];
    const gap = Math.round((next.start - cur.end) * 10) / 10;
    if (gap >= minGap) {
      gaps.push({
        afterCueId: cur.id,
        startSec: cur.end,
        endSec: next.start,
        gapSec: gap,
        startFormatted: formatCueClock(cur.end),
      });
    }
  }
  return gaps;
}

function parseFlexibleTimecode(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

/** Parse local .srt, .vtt, .sbv, or .lrc subtitle files directly into TranscriptCue[]. */
export function parseLocalSubtitleFile(raw: string): TranscriptCue[] {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  // LRC format: [mm:ss.xx] lyric
  if (/^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/m.test(text) && !text.includes("-->")) {
    const entries: Array<{ start: number; text: string }> = [];
    for (const line of text.split("\n")) {
      const m = line.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
      if (!m) continue;
      const start = Number(m[1]) * 60 + Number(m[2]);
      const body = m[3].trim();
      if (Number.isFinite(start) && body) entries.push({ start, text: body });
    }
    return entries.map((e, idx) => {
      const end = entries[idx + 1] ? Math.max(e.start + 0.5, entries[idx + 1].start) : e.start + 3;
      return {
        id: idx,
        start: e.start,
        end,
        startFormatted: formatCueClock(e.start),
        endFormatted: formatCueClock(end),
        text: e.text,
      };
    });
  }

  // SRT / VTT / SBV blocks
  const blocks = text.split(/\n{2,}/);
  const cues: TranscriptCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length || lines[0].startsWith("WEBVTT") || lines[0].startsWith("NOTE")) continue;

    let timeIdx = lines.findIndex((l) => l.includes("-->"));
    let start: number | null = null;
    let end: number | null = null;

    if (timeIdx >= 0) {
      const [sRaw, eRaw] = lines[timeIdx].split("-->").map((s) => s.trim().split(/\s+/)[0]);
      start = parseFlexibleTimecode(sRaw ?? "");
      end = parseFlexibleTimecode(eRaw ?? "");
    } else if (/^\d{1,2}:\d{2}:\d{2}\.\d+,\d{1,2}:\d{2}:\d{2}\.\d+$/.test(lines[0])) {
      // YouTube SBV: 0:00:01.000,0:00:04.500
      timeIdx = 0;
      const [sRaw, eRaw] = lines[0].split(",");
      start = parseFlexibleTimecode(sRaw ?? "");
      end = parseFlexibleTimecode(eRaw ?? "");
    }

    if (start == null || end == null) continue;
    const body = lines
      .slice(timeIdx + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (!body) continue;
    const safeEnd = Math.max(start + 0.2, end);
    cues.push({
      id: cues.length,
      start,
      end: safeEnd,
      startFormatted: formatCueClock(start),
      endFormatted: formatCueClock(safeEnd),
      text: body,
    });
  }
  return cues;
}

export type RedactOptions = {
  emails?: boolean;
  phones?: boolean;
  urls?: boolean;
  ips?: boolean;
  customWords?: string[];
  replacement?: string;
};

/** Redact PII (emails, phones, URLs, IPs) and custom words across transcript cues. */
export function redactTranscriptCues(
  cues: TranscriptCue[],
  opts: RedactOptions,
): { cues: TranscriptCue[]; redactionCount: number } {
  const token = opts.replacement?.trim() || "[REDACTED]";
  const patterns: RegExp[] = [];
  if (opts.emails) patterns.push(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g);
  if (opts.urls) patterns.push(/\bhttps?:\/\/[^\s)]+/gi);
  if (opts.ips) patterns.push(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g);
  if (opts.phones) patterns.push(/(?:\+?\d{1,3}[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g);
  for (const w of opts.customWords ?? []) {
    const clean = w.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    patterns.push(new RegExp(`\\b${escaped}\\b`, "gi"));
  }
  if (!patterns.length) return { cues, redactionCount: 0 };

  let redactionCount = 0;
  const next = cues.map((cue) => {
    let text = cue.text;
    for (const re of patterns) {
      text = text.replace(re, () => {
        redactionCount += 1;
        return token;
      });
    }
    return text === cue.text ? cue : { ...cue, text };
  });
  return { cues: next, redactionCount };
}

/** Redact the source tracks before alignment. Timing edits can expose new overlaps later. */
export function redactTranscriptTracks(base: TranscriptCue[], secondary: TranscriptCue[], options: RedactOptions) {
  const primary = redactTranscriptCues(base, options);
  const translation = redactTranscriptCues(secondary, options);
  return { primary, translation, total: primary.redactionCount + translation.redactionCount };
}

export type TranscriptEntities = {
  acronyms: Array<{ term: string; count: number }>;
  stats: Array<{ value: string; cueId: number; start: number; startFormatted: string }>;
  properNouns: Array<{ term: string; count: number }>;
  questions: Array<{ text: string; cueId: number; start: number; startFormatted: string }>;
};

const COMMON_TITLE_WORDS = new Set([
  "The", "This", "That", "There", "Their", "They", "These", "Those", "What", "When", "Where", "Which", "While",
  "With", "From", "Into", "About", "After", "Before", "Today", "Tomorrow", "Yesterday", "Here", "Just", "Like",
  "Right", "Well", "Yeah", "Okay", "Actually", "Basically", "Because", "However", "First", "Second", "Third",
  "Speaker", "And", "But", "For", "Not", "You", "Your", "Our", "Now", "One", "Two", "Three", "How", "Why", "Who",
]);

/** Extract acronyms, numbers/stats, proper nouns, and questions from transcript cues. */
export function extractTranscriptEntities(cues: TranscriptCue[]): TranscriptEntities {
  const acronymCounts = new Map<string, number>();
  const properCounts = new Map<string, number>();
  const stats: TranscriptEntities["stats"] = [];
  const questions: TranscriptEntities["questions"] = [];

  for (const cue of cues) {
    const flat = cue.text.replace(/\s+/g, " ").trim();
    if (!flat) continue;

    for (const m of flat.matchAll(/\b[A-Z]{2,6}(?:\d{1,2})?\b/g)) {
      const term = m[0];
      if (term === "OK" || term === "TV" || term === "AM" || term === "PM") continue;
      acronymCounts.set(term, (acronymCounts.get(term) ?? 0) + 1);
    }

    for (const m of flat.matchAll(/(?:\$\d[\d,.]*(?:\s?(?:million|billion|thousand|k|m|b))?|\b\d+(?:\.\d+)?%|\b\d[\d,.]+\s?(?:million|billion|thousand|gb|tb|mb|ghz|fps|ms|hz|wpm)\b)/gi)) {
      if (stats.length < 25) {
        stats.push({ value: m[0].trim(), cueId: cue.id, start: cue.start, startFormatted: cue.startFormatted });
      }
    }

    for (const m of flat.matchAll(/\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/g)) {
      const term = m[1];
      if (COMMON_TITLE_WORDS.has(term) || COMMON_TITLE_WORDS.has(term.split(" ")[0])) continue;
      properCounts.set(term, (properCounts.get(term) ?? 0) + 1);
    }

    if (flat.includes("?") && questions.length < 20) {
      questions.push({ text: flat, cueId: cue.id, start: cue.start, startFormatted: cue.startFormatted });
    }
  }

  return {
    acronyms: [...acronymCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([term, count]) => ({ term, count })),
    properNouns: [...properCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([term, count]) => ({ term, count })),
    stats,
    questions,
  };
}

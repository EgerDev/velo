import assert from "node:assert/strict";
import { test } from "node:test";
import { ytdlpJsonToFormats } from "./ytdlp-formats.ts";

test("yt-dlp JSON maps 137 1080p and HLS 96 muxed", () => {
  const formats = ytdlpJsonToFormats([
    { format_id: "137", vcodec: "avc1.640028", acodec: "none", ext: "mp4", height: 1080, fps: 25, filesize: 80_000_000, tbr: 3000 },
    { format_id: "96", vcodec: "avc1.640028", acodec: "mp4a.40.2", ext: "mp4", height: 1080, fps: 25, protocol: "m3u8", tbr: 4600 },
    { format_id: "sb0", vcodec: "none", acodec: "none", ext: "mhtml" },
    { format_id: "18", vcodec: "avc1.42001E", acodec: "mp4a.40.2", ext: "mp4", height: 360, fps: 25, filesize: 600_000 },
  ]);
  assert.equal(formats.find((item) => item.itag === 137)?.height, 1080);
  assert.equal(formats.find((item) => item.itag === 137)?.kind, "video");
  assert.equal(formats.find((item) => item.itag === 96)?.kind, "av");
  assert.equal(formats.find((item) => item.itag === 96)?.hasAudio, true);
  assert.ok(!formats.some((item) => item.itag === 0 || item.ext === "mhtml"));
});


test("exact yt-dlp format ids survive parsing so a chosen track can be downloaded exactly", () => {
  const formats = ytdlpJsonToFormats([
    { format_id: "140-12", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "fr", format_note: "French, medium", language_preference: -1 },
    { format_id: "140-23", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "en-US", format_note: "English (US) original (default), medium", language_preference: 10 },
    { format_id: "251-4", vcodec: "none", acodec: "opus", ext: "webm", tbr: 100, language: "fr", format_note: "French, low", language_preference: -1 },
  ] satisfies import("./ytdlp-formats.ts").YtDlpJsonFormat[]);
  const french = formats.find((f) => f.language === "fr" && f.itag === 140);
  assert.equal(french?.formatId, "140-12");
  const original = formats.find((f) => f.language === "en-US");
  assert.equal(original?.formatId, "140-23");
});

test("multi-track variants sharing one itag all survive instead of collapsing to an arbitrary one", () => {
  const formats = ytdlpJsonToFormats([
    { format_id: "140-0", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "vi", format_note: "Vietnamese, medium", language_preference: -1 },
    { format_id: "140-12", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "fr", format_note: "French, medium", language_preference: -1 },
    { format_id: "140-23", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "en-US", format_note: "English (US) original (default), medium", language_preference: 10 },
  ]);
  const audio140 = formats.filter((f) => f.itag === 140 && f.kind === "audio");
  assert.equal(audio140.length, 3);
  assert.deepEqual(audio140.map((f) => f.language).sort(), ["en-US", "fr", "vi"]);
});

test("roles come from language_preference and notes: original, descriptive, dub", () => {
  const formats = ytdlpJsonToFormats([
    { format_id: "140-23", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "en-US", format_note: "English (US) original (default), medium", language_preference: 10 },
    { format_id: "140-12", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "fr", format_note: "French, medium", language_preference: -1 },
    { format_id: "140-30", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "en-US-desc", format_note: "English (US) descriptive, medium", language_preference: -10 },
  ]);
  const orig = formats.find((f) => f.formatId === "140-23");
  const dub = formats.find((f) => f.formatId === "140-12");
  const desc = formats.find((f) => f.formatId === "140-30");
  assert.equal(orig?.isOriginal, true);
  assert.equal(orig?.isDubbed, false);
  assert.equal(dub?.isOriginal, false);
  assert.equal(dub?.isDubbed, true);
  assert.equal(desc?.isDescriptive, true);
  assert.equal(desc?.isOriginal, false);
});

test("protocol duplicates of the same track still collapse to one entry", () => {
  const formats = ytdlpJsonToFormats([
    { format_id: "140-12", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "fr", format_note: "French, medium", language_preference: -1, protocol: "https" },
    { format_id: "140-12", vcodec: "none", acodec: "mp4a.40.2", ext: "m4a", tbr: 128, language: "fr", format_note: "French, medium", language_preference: -1, protocol: "http_dash_segments" },
  ]);
  assert.equal(formats.filter((f) => f.formatId === "140-12").length, 1);
});

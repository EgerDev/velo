import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import {
  audioCueSheetSidecar,
  buildArchivalBundleZip,
  chaptersVttSidecar,
  descriptionSidecar,
  infoJsonSidecar,
  logseqNoteSidecar,
  mediaServerNfoSidecar,
  obsidianNoteSidecar,
  ytdlpConfSidecar,
} from "./sidecars.ts";
import { parseChapters } from "./chapters.ts";
import type { ResolvedVideo } from "./youtube-types.ts";

describe("descriptionSidecar", () => {
  it("writes a titled .description.txt", () => {
    const sc = descriptionSidecar("My Video: Part 1", "Line one\nLine two");
    assert.ok(sc);
    assert.equal(sc.filename, "My_Video_Part_1.description.txt");
    assert.equal(sc.content, "My Video: Part 1\n\nLine one\nLine two\n");
    assert.equal(sc.mimeType, "text/plain;charset=utf-8");
  });

  it("returns null for empty or whitespace descriptions", () => {
    assert.equal(descriptionSidecar("t", ""), null);
    assert.equal(descriptionSidecar("t", "   \n  "), null);
    assert.equal(descriptionSidecar("t", null), null);
  });
});

describe("chaptersVttSidecar", () => {
  it("emits a WebVTT cue per chapter with HH:MM:SS.mmm stamps", () => {
    const chapters = parseChapters("0:00 Intro\n1:30 Body\n3:00 End", 240);
    const sc = chaptersVttSidecar("Talk", chapters);
    assert.ok(sc);
    assert.equal(sc.filename, "Talk.chapters.vtt");
    assert.equal(sc.mimeType, "text/vtt;charset=utf-8");
    assert.match(sc.content, /^WEBVTT\n/);
    assert.match(sc.content, /00:00:00\.000 --> 00:01:30\.000\nIntro/);
    assert.match(sc.content, /00:03:00\.000 --> 00:04:00\.000\nEnd/);
  });

  it("escapes WebVTT markup characters in chapter titles", () => {
    const chapters = parseChapters("0:00 <Intro> Q&A\n1:00 A --> B", 120);
    const sc = chaptersVttSidecar("Talk", chapters);
    assert.ok(sc);
    assert.match(sc.content, /\n&lt;Intro> Q&amp;A\n/);
    // Only the timing lines may carry "-->".
    assert.match(sc.content, /\nA → B\n/);
    assert.equal(sc.content.match(/-->/g)?.length, 2);
  });

  it("rolls a rounded-up millisecond into the next second instead of a 4-digit field", () => {
    // 12.9996 rounds to 13.000; rounding the fraction on its own gave
    // "00:00:12.1000", which is not a WebVTT timestamp.
    const sc = chaptersVttSidecar("Talk", [
      { index: 0, start: 5, end: 12.9996, startFormatted: "0:05", title: "Body" },
      { index: 1, start: 12.9996, end: 59.9999, startFormatted: "0:12", title: "End" },
    ]);
    assert.ok(sc);
    assert.match(sc.content, /00:00:05\.000 --> 00:00:13\.000\nBody/);
    assert.match(sc.content, /00:00:13\.000 --> 00:01:00\.000\nEnd/);
    assert.doesNotMatch(sc.content, /\.\d{4}/);
  });

  it("returns null when there are no chapters", () => {
    assert.equal(chaptersVttSidecar("Talk", []), null);
  });
});

const SAMPLE_VIDEO: ResolvedVideo = {
  id: "dQw4w9WgXcQ",
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  title: 'Test & "Demo" <Video>',
  author: "Creator & Co",
  authorUrl: "https://www.youtube.com/channel/UC12345",
  duration: 212,
  thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
  viewCount: 1000,
  likeCount: 50,
  publishedAt: "2025-06-15T12:00:00.000Z",
  isLive: false,
  isUpcoming: false,
  description: "Hello world #music #retro",
  presets: [],
  formats: [],
  captions: [],
};

describe("archival metadata sidecars", () => {
  it("builds yt-dlp compatible .info.json", () => {
    const sc = infoJsonSidecar(SAMPLE_VIDEO, [
      { index: 0, start: 0, end: 30, startFormatted: "0:00", title: "Intro" },
    ]);
    assert.ok(sc.filename.endsWith(".info.json"));
    const parsed = JSON.parse(sc.content);
    assert.equal(parsed.id, "dQw4w9WgXcQ");
    assert.equal(parsed.upload_date, "20250615");
    assert.deepEqual(parsed.tags, ["music", "retro"]);
    assert.equal(parsed.chapters[0].title, "Intro");
  });

  it("builds XML-escaped Kodi/Jellyfin .nfo", () => {
    const sc = mediaServerNfoSidecar(SAMPLE_VIDEO);
    assert.ok(sc.filename.endsWith(".nfo"));
    assert.ok(sc.content.includes("<title>Test &amp; &quot;Demo&quot; &lt;Video&gt;</title>"));
    assert.ok(sc.content.includes('<uniqueid type="youtube" default="true">dQw4w9WgXcQ</uniqueid>'));
    assert.ok(sc.content.includes("<year>2025</year>"));
    assert.ok(sc.content.includes("<tag>music</tag>"));
  });

  it("builds Obsidian Markdown note with YAML frontmatter and chapter links", () => {
    const sc = obsidianNoteSidecar(SAMPLE_VIDEO, [
      { index: 0, start: 45, end: 90, startFormatted: "0:45", title: "Hook" },
    ]);
    assert.ok(sc.filename.endsWith(".md"));
    assert.ok(sc.content.startsWith("---\n"));
    assert.ok(sc.content.includes('video_id: "dQw4w9WgXcQ"'));
    assert.ok(sc.content.includes("- [0:45](https://youtu.be/dQw4w9WgXcQ?t=45) Hook"));
  });

  it("builds Logseq outliner note, FLAC .cue sheet, yt-dlp.conf, and full archival ZIP bundle", () => {
    const chapters = [
      { index: 0, start: 0, end: 65.5, startFormatted: "0:00", title: "Opening" },
      { index: 1, start: 65.5, end: 120, startFormatted: "1:05", title: "Deep Dive" },
    ];
    const logseq = logseqNoteSidecar(SAMPLE_VIDEO, chapters);
    assert.ok(logseq.filename.endsWith(".logseq.md"));
    assert.ok(logseq.content.includes("channel:: [[Creator & Co]]"));
    assert.ok(logseq.content.includes("- [1:05](https://youtu.be/dQw4w9WgXcQ?t=65) Deep Dive"));

    const cue = audioCueSheetSidecar(SAMPLE_VIDEO, chapters);
    assert.ok(cue);
    assert.ok(cue.filename.endsWith(".cue"));
    assert.ok(cue.content.includes("TRACK 01 AUDIO"));
    assert.ok(cue.content.includes("INDEX 01 01:05:38"));
    assert.equal(audioCueSheetSidecar(SAMPLE_VIDEO, []), null);

    const conf = ytdlpConfSidecar({
      preferredCodec: "h264",
      defaultQuality: "1080",
      embedMetadata: true,
      removeSponsorblock: true,
    });
    assert.equal(conf.filename, "yt-dlp.conf");
    assert.ok(conf.content.includes("[height<=1080][vcodec^=avc1]"));
    assert.ok(conf.content.includes("--embed-metadata"));
    assert.ok(conf.content.includes("--sponsorblock-remove default"));

    const bundle = buildArchivalBundleZip(SAMPLE_VIDEO, chapters, { embedMetadata: true });
    assert.ok(bundle.filename.endsWith("-archive-bundle.zip"));
    assert.equal(bundle.fileCount, 8);
    const extracted = unzipSync(bundle.bytes);
    const names = Object.keys(extracted);
    assert.ok(names.includes("yt-dlp.conf"));
    assert.ok(names.some((n) => n.endsWith(".info.json")));
    assert.ok(names.some((n) => n.endsWith(".cue")));
    assert.ok(strFromU8(extracted["yt-dlp.conf"]).includes("--embed-metadata"));
  });
});

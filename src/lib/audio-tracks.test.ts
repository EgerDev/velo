import assert from "node:assert/strict";
import { test } from "node:test";
import { audioTracksFromFormats, hasMultipleAudioTracks, mergeTrackFormatIds, resolveTrackForItag } from "./audio-tracks.ts";
import type { VideoFormat } from "./youtube-types.ts";

function audio(overrides: Partial<VideoFormat> & { itag: number }): VideoFormat {
  return {
    kind: "audio",
    qualityLabel: "Audio",
    height: null,
    fps: null,
    ext: "m4a",
    mime: "audio/mp4",
    codec: "AAC",
    bitrate: 128000,
    size: null,
    hasAudio: true,
    hasVideo: false,
    language: null,
    isOriginal: false,
    isDubbed: false,
    isAutoDubbed: false,
    isDescriptive: false,
    isSecondary: false,
    ...overrides,
  };
}

function multiTrackFormats(): VideoFormat[] {
  const rows: Array<[itag: number, suffix: number, lang: string, role: "orig" | "dub" | "desc"]> = [
    [140, 23, "en-US", "orig"],
    [140, 12, "fr", "dub"],
    [140, 5, "de", "dub"],
    [251, 8, "en-US", "orig"],
    [251, 4, "fr", "dub"],
    [251, 2, "de", "dub"],
    [140, 30, "en-US-desc", "desc"],
  ];
  return rows.map(([itag, suffix, language, role]) =>
    audio({
      itag,
      formatId: `${itag}-${suffix}`,
      language,
      isOriginal: role === "orig",
      isDubbed: role === "dub",
      isDescriptive: role === "desc",
      ext: itag === 251 ? "webm" : "m4a",
      codec: itag === 251 ? "Opus" : "AAC",
    }),
  );
}

test("audioTracksFromFormats groups per-itag variants into one selectable track", () => {
  const tracks = audioTracksFromFormats(multiTrackFormats());
  assert.equal(tracks.length, 4);
  const french = tracks.find((t) => t.language === "fr");
  assert.ok(french);
  assert.deepEqual(french.ids, { 140: "140-12", 251: "251-4" });
  assert.equal(french.role, "dub");
});

test("the original track sorts first and descriptive last", () => {
  const tracks = audioTracksFromFormats(multiTrackFormats());
  assert.equal(tracks[0]?.role, "original");
  assert.equal(tracks[0]?.language, "en-US");
  assert.equal(tracks.at(-1)?.role, "descriptive");
});

test("track labels name the language and mark original or descriptive roles", () => {
  const tracks = audioTracksFromFormats(multiTrackFormats());
  const original = tracks.find((t) => t.role === "original");
  const french = tracks.find((t) => t.language === "fr");
  const desc = tracks.find((t) => t.role === "descriptive");
  assert.match(original?.label ?? "", /English/);
  assert.match(original?.label ?? "", /original/i);
  assert.match(french?.label ?? "", /French/);
  assert.doesNotMatch(french?.label ?? "", /original/i);
  assert.match(desc?.label ?? "", /descriptive/i);
});

test("a single-track video yields one original track, not a confusing empty list", () => {
  const tracks = audioTracksFromFormats([audio({ itag: 140, isOriginal: true })]);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0]?.role, "original");
});

test("formats without yt-dlp exact ids do not invent them", () => {
  const tracks = audioTracksFromFormats([
    audio({ itag: 140, language: "en", isOriginal: true }),
    audio({ itag: 140, language: "fr", isDubbed: true }),
  ]);
  const french = tracks.find((t) => t.language === "fr");
  assert.equal(french?.exact, false);
  assert.deepEqual(french?.ids, {});
});

test("resolveTrackForItag picks the exact id for the preset's audio family", () => {
  const tracks = audioTracksFromFormats(multiTrackFormats());
  const french = tracks.find((t) => t.language === "fr")!;
  assert.equal(resolveTrackForItag(french, 140), "140-12");
  assert.equal(resolveTrackForItag(french, 251), "251-4");
  assert.equal(resolveTrackForItag(french, 249), null);
});


test("hasMultipleAudioTracks detects dubbed variants and ignores single-track videos", () => {
  assert.equal(hasMultipleAudioTracks(multiTrackFormats()), true);
  assert.equal(hasMultipleAudioTracks([audio({ itag: 140, isOriginal: true })]), false);
  assert.equal(
    hasMultipleAudioTracks([
      audio({ itag: 140, isOriginal: true }),
      audio({ itag: 251, isOriginal: true, ext: "webm", codec: "Opus" }),
    ]),
    false,
  );
});

test("mergeTrackFormatIds copies exact ids onto matching innertube audio entries", () => {
  const innertube = [
    audio({ itag: 140, language: "en-US", isOriginal: true }),
    audio({ itag: 140, language: "fr", isDubbed: true }),
    audio({ itag: 251, language: "fr", isDubbed: true, ext: "webm", codec: "Opus" }),
  ];
  const ytdlp = [
    audio({ itag: 140, formatId: "140-23", language: "en-US", isOriginal: true }),
    audio({ itag: 140, formatId: "140-12", language: "fr", isDubbed: true }),
    audio({ itag: 251, formatId: "251-4", language: "fr", isDubbed: true, ext: "webm", codec: "Opus" }),
  ];
  const merged = mergeTrackFormatIds(innertube, ytdlp);
  assert.equal(merged.find((f) => f.itag === 140 && f.language === "fr")?.formatId, "140-12");
  assert.equal(merged.find((f) => f.itag === 140 && f.language === "en-US")?.formatId, "140-23");
  assert.equal(merged.find((f) => f.itag === 251)?.formatId, "251-4");
  // Video-only formats pass through untouched and the list is not reordered.
  const withVideo = [
    { ...audio({ itag: 137 }), kind: "video" as const, hasAudio: false, hasVideo: true, language: null },
    ...innertube,
  ];
  const out = mergeTrackFormatIds(withVideo, ytdlp);
  assert.equal(out.length, withVideo.length);
  assert.equal(out[0]?.itag, 137);
});


test("track selection for download only ships when exact ids are known", async () => {
  const { trackSelectionForDownload } = await import("./audio-tracks.ts");
  const exact = audioTracksFromFormats(multiTrackFormats()).find((t) => t.language === "fr")!;
  assert.deepEqual(trackSelectionForDownload(exact), { language: "fr", ids: { 140: "140-12", 251: "251-4" } });
  const vague = audioTracksFromFormats([
    audio({ itag: 140, language: "en", isOriginal: true }),
    audio({ itag: 140, language: "fr", isDubbed: true }),
  ]).find((t) => t.language === "fr")!;
  assert.equal(trackSelectionForDownload(vague), null);
});


test("the original track uses the legacy path — bestaudio already sorts original first and premuxed stays cheap", async () => {
  const { trackSelectionForDownload } = await import("./audio-tracks.ts");
  const original = audioTracksFromFormats(multiTrackFormats()).find((t) => t.role === "original")!;
  assert.equal(trackSelectionForDownload(original), null);
});

test("a DASH-only listing retains the exact enumerated language id on the wire", () => {
  const [track] = audioTracksFromFormats([audio({ itag: 140, formatId: "140-12-dashy", language: "fr" })]);
  assert.equal(resolveTrackForItag(track, 140), "140-12");
});

test("Recent cannot inherit an arbitrary raw language after a preset disappears", async () => {
  const { historyPreset } = await import("./home-actions.ts");
  const formats = ["fr", "de"].map((language, index) => audio({
    itag: 251, formatId: "251-" + index, language, isDubbed: true, ext: "webm",
  }));
  const video = {
    id: "aaaaaaaaaaa", presets: [], formats, duration: 20, title: "Fixture", author: "Fixture",
    thumbnail: "", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", captions: [],
    authorUrl: null, viewCount: null, likeCount: null, publishedAt: null, isLive: false, isUpcoming: false, description: null,
  };
  const item = { ...video, lastItag: 251, lastPreset: "Audio", lastExt: "webm", downloadedAt: 1 };
  assert.equal(historyPreset(video, item).formatTrack, undefined);
  const audioTrack = { language: "de", ids: { 251: "251-1" } };
  assert.deepEqual(historyPreset(video, { ...item, audioTrack }).formatTrack, audioTrack);
  assert.throws(() => historyPreset(video, { ...item, lastItag: 140 }), /no longer available/);
});

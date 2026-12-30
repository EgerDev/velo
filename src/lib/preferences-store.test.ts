import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PREFERENCES,
  pickCaptionTrack,
  pickSmartPreset,
  readPreferences,
  sanitizePreferences,
  writePreferences,
} from "./preferences-store.ts";
import type { VideoPreset } from "./youtube-types.ts";

function makePreset(overrides: Partial<VideoPreset> & { id: string; itag: number }): VideoPreset {
  return {
    kind: "av",
    title: overrides.id,
    hint: "",
    ext: "mp4",
    codec: "H.264",
    size: null,
    height: 1080,
    hasAudio: true,
    ...overrides,
  };
}

test("sanitizePreferences clamps invalid values and preserves valid ones", () => {
  const clean = sanitizePreferences({
    preferredMaxQuality: "4k",
    preferredCodec: "AV1",
    preferredCaptionLang: "es",
    autoPasteFetch: true,
    defaultEmbedMetadata: true,
    theme: "light",
    density: "compact",
    bandwidthMbps: 999999,
  });
  assert.equal(clean.preferredMaxQuality, "4k");
  assert.equal(clean.preferredCodec, "AV1");
  assert.equal(clean.preferredCaptionLang, "es");
  assert.equal(clean.autoPasteFetch, true);
  assert.equal(clean.defaultEmbedMetadata, true);
  assert.equal(clean.theme, "light");
  assert.equal(clean.density, "compact");
  assert.equal(clean.bandwidthMbps, 10000);

  const fallback = sanitizePreferences({ preferredMaxQuality: "99k", theme: "neon", bandwidthMbps: -5 });
  assert.equal(fallback.preferredMaxQuality, DEFAULT_PREFERENCES.preferredMaxQuality);
  assert.equal(fallback.theme, DEFAULT_PREFERENCES.theme);
  assert.equal(fallback.bandwidthMbps, 1);
});

test("pickSmartPreset honors quality ceiling, audio mode, and codec preference", () => {
  const presets: VideoPreset[] = [
    makePreset({ id: "uhd", itag: 313, height: 2160, codec: "VP9" }),
    makePreset({ id: "fullhd", itag: 137, height: 1080, codec: "H.264", recommended: true }),
    makePreset({ id: "av1", itag: 399, height: 1080, codec: "AV1" }),
    makePreset({ id: "hd", itag: 22, height: 720, codec: "H.264" }),
    makePreset({ id: "audio", itag: 140, kind: "audio", height: null, codec: "AAC", ext: "m4a" }),
  ];

  assert.equal(pickSmartPreset(presets, { preferredMaxQuality: "1080p", preferredCodec: "AV1" })?.id, "av1");
  assert.equal(pickSmartPreset(presets, { preferredMaxQuality: "1080p", preferredCodec: "H.264" })?.id, "fullhd");
  assert.equal(pickSmartPreset(presets, { preferredMaxQuality: "720p", preferredCodec: "auto" })?.id, "hd");
  assert.equal(pickSmartPreset(presets, { preferredMaxQuality: "4k", preferredCodec: "auto" })?.id, "uhd");
  assert.equal(pickSmartPreset(presets, { preferredMaxQuality: "audio", preferredCodec: "auto" })?.id, "audio");
});

test("readPreferences and writePreferences round-trip via custom storage", () => {
  const map = new Map<string, string>();
  const storage: Storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
  assert.equal(readPreferences(storage).theme, "dark");
  for (const theme of ["dark", "landscape", "system", "light"] as const) {
    assert.equal(writePreferences({ ...DEFAULT_PREFERENCES, theme }, storage), true);
    assert.equal(readPreferences(storage).theme, theme);
  }
  writePreferences({ ...DEFAULT_PREFERENCES, preferredMaxQuality: "720p", theme: "light" }, storage);
  const loaded = readPreferences(storage);
  assert.equal(loaded.preferredMaxQuality, "720p");
  assert.equal(loaded.theme, "light");
});

test("Studio prefers a link language, then the saved track, English, and finally the first track", () => {
  const tracks = ["fr", "en", "es-MX", "es"].map(languageCode => ({
    languageCode, languageName: languageCode, kind: "manual" as const, vssId: "." + languageCode,
  }));
  const { preferredCaptionLang } = sanitizePreferences({ preferredCaptionLang: " es " });
  assert.equal(pickCaptionTrack(tracks, "fr", preferredCaptionLang), tracks[0]);
  assert.equal(pickCaptionTrack(tracks, "it", preferredCaptionLang), tracks[3]);
  assert.equal(pickCaptionTrack(tracks.slice(0, 3), null, preferredCaptionLang), tracks[2]);
  assert.equal(pickCaptionTrack(tracks, null, "de"), tracks[1]);
  assert.equal(pickCaptionTrack(tracks.slice(0, 1), null, "de"), tracks[0]);
  assert.equal(pickCaptionTrack([], null, "es"), undefined);
});

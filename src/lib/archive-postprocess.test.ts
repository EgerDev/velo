import assert from "node:assert/strict";
import { test } from "node:test";
import {
  archiveDownloadFilename,
  archivedHistoryArtifact,
  archiveOptionsForPresetKind,
  archiveOutputExt,
  archivePostprocessCacheVariant,
  defaultArchivePostprocessOptions,
  normalizeArchivePostprocess,
} from "./archive-postprocess.ts";

test("postprocess normalization keeps explicit archival variants and sanitizes the subtitle language", () => {
  const normalized = normalizeArchivePostprocess({
    embedMetadata: true,
    embedChapters: false,
    embedThumbnail: true,
    embedSubtitles: true,
    subtitleLang: " PT-BR ",
    subtitleAuto: true,
    removeSponsorblock: true,
    splitChapters: true,
  });
  assert.deepEqual(normalized, {
    embedMetadata: true,
    embedChapters: false,
    embedThumbnail: true,
    embedSubtitles: true,
    subtitleLang: "pt-br",
    subtitleAuto: true,
    removeSponsorblock: true,
    splitChapters: true,
  });
});

test("cache variants change for every archival option instead of sharing the plain media cache entry", () => {
  const base = defaultArchivePostprocessOptions();
  const meta = { ...base, embedMetadata: true };
  const chapters = { ...base, embedChapters: true };
  const thumb = { ...base, embedThumbnail: true };
  const sponsor = { ...base, removeSponsorblock: true };
  const split = { ...base, splitChapters: true };
  const subsEn = { ...base, embedSubtitles: true, subtitleLang: "en", subtitleAuto: false };
  const subsEs = { ...base, embedSubtitles: true, subtitleLang: "es", subtitleAuto: false };
  const subsAuto = { ...subsEn, subtitleAuto: true };

  assert.equal(archivePostprocessCacheVariant(base), "");
  const variants = [meta, chapters, thumb, sponsor, split, subsEn, subsEs, subsAuto].map(archivePostprocessCacheVariant);
  assert.equal(new Set(variants).size, variants.length);
  for (const variant of variants) assert.notEqual(variant, "");
  assert.equal(archivePostprocessCacheVariant({ ...meta, embedChapters: false }), archivePostprocessCacheVariant(meta));
});

test("the preferred embedded subtitle track is manual English first, then any manual track, then captions", () => {
  assert.deepEqual(defaultArchivePostprocessOptions().embedSubtitles, false);
  assert.deepEqual(defaultArchivePostprocessOptions([
    { languageCode: "es", languageName: "Spanish", kind: "asr", vssId: "a.es" },
    { languageCode: "en", languageName: "English", kind: "asr", vssId: "a.en" },
    { languageCode: "en", languageName: "English", kind: "manual", vssId: ".en" },
  ]), {
    embedMetadata: false,
    embedChapters: false,
    embedThumbnail: false,
    embedSubtitles: false,
    subtitleLang: "en",
    subtitleAuto: false,
    removeSponsorblock: false,
    splitChapters: false,
  });
  assert.equal(
    defaultArchivePostprocessOptions([
      { languageCode: "es", languageName: "Spanish", kind: "manual", vssId: ".es" },
      { languageCode: "en", languageName: "English", kind: "asr", vssId: "a.en" },
    ]).subtitleLang,
    "es",
  );
  assert.equal(
    defaultArchivePostprocessOptions([
      { languageCode: "es", languageName: "Spanish", kind: "asr", vssId: "a.es" },
    ]).subtitleAuto,
    true,
  );
});

test("audio presets do not silently request embedded subtitles", () => {
  const options = {
    ...defaultArchivePostprocessOptions(),
    embedSubtitles: true,
    subtitleLang: "en",
    embedMetadata: true,
  };
  assert.equal(archiveOptionsForPresetKind(options, "audio").embedSubtitles, false);
  assert.equal(archiveOptionsForPresetKind(options, "av").embedSubtitles, true);
  assert.equal(archiveOptionsForPresetKind(options, "audio").embedMetadata, true);
});


test("split-chapter downloads are named and reported as zip archives", () => {
  const plain = defaultArchivePostprocessOptions();
  const split = { ...plain, splitChapters: true };
  assert.equal(archiveOutputExt("mp4", plain), "mp4");
  assert.equal(archiveOutputExt("mp4", split), "zip");
  assert.equal(archiveDownloadFilename("A video", "mp4", plain), "A video.mp4");
  assert.equal(archiveDownloadFilename("A video", "mp4", split), "A video - chapters.zip");
});


test("history artifacts preserve the postprocess variant needed for an honest redownload", () => {
  const split = { ...defaultArchivePostprocessOptions(), splitChapters: true };
  assert.deepEqual(archivedHistoryArtifact({
    title: "A video",
    lastExt: "zip",
    postprocess: split,
  }), {
    filename: "A video - chapters.zip",
    cacheVariant: "v2:zip|split",
    postprocess: split,
  });
  assert.deepEqual(archivedHistoryArtifact({ title: "A video", lastExt: "mp4" }), {
    filename: "A video.mp4",
    cacheVariant: "v2:mp4",
    postprocess: undefined,
  });
});


test("history artifacts include the audio track in the cache variant", () => {
  const artifact = archivedHistoryArtifact({
    title: "A video",
    lastExt: "mp4",
    audioTrack: { language: "fr", ids: { 140: "140-12", 251: "251-4" } },
  });
  assert.match(artifact.cacheVariant, /tr:140-12/);
});

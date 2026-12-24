import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEquivalentYtdlpCommand } from "./ytdlp-command-preview.ts";
import { defaultArchivePostprocessOptions } from "./archive-postprocess.ts";

test("buildEquivalentYtdlpCommand mirrors selected preset, exact track, archive flags, and clip range", () => {
  const cmd = buildEquivalentYtdlpCommand({
    video: { id: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    preset: {
      id: "fullhd",
      kind: "av",
      title: "1080p",
      hint: "",
      ext: "mp4",
      codec: "H.264",
      size: null,
      height: 1080,
      itag: 137,
      audioItag: 140,
      hasAudio: true,
    },
    audioTrack: {
      key: "fr-FR:dub",
      language: "fr-FR",
      role: "dub",
      label: "French (Dub)",
      exact: true,
      ids: { 140: "140-4" },
    },
    archiveOptions: {
      ...defaultArchivePostprocessOptions(),
      embedMetadata: true,
      embedChapters: true,
      removeSponsorblock: true,
    },
    clipRange: { start: 15, end: 45 },
  });

  assert.ok(cmd.includes("137+140-4"));
  assert.ok(cmd.includes("--embed-metadata"));
  assert.ok(cmd.includes("--embed-chapters"));
  assert.ok(cmd.includes("--sponsorblock-remove default"));
  assert.ok(cmd.includes("--download-sections '*15-45'"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadPresetFile } from "./download-client.ts";
import { defaultArchivePostprocessOptions } from "./archive-postprocess.ts";
import type { VideoPreset } from "./youtube-types.ts";

function preset(): VideoPreset {
  return {
    id: "hd",
    itag: 22,
    kind: "av",
    title: "720p HD",
    hint: "muxed",
    ext: "mp4",
    codec: "H.264",
    size: null,
    height: 720,
    hasAudio: true,
  };
}

test("archival options reach the builder and block the unprocessed hybrid fallback", async () => {
  const builder: { input?: Record<string, unknown> } = {};
  let hybridCalls = 0;
  const postprocess = { ...defaultArchivePostprocessOptions(), embedMetadata: true };

  await assert.rejects(
    () =>
      downloadPresetFile(
        {
          videoId: "jNQXAC9IVRw",
          title: "Me at the zoo",
          preset: preset(),
          postprocess,
          onProgress: () => {},
        },
        {
          downloadViaBuilder: async (input) => {
            builder.input = input as unknown as Record<string, unknown>;
            throw new Error("HTTP Error 403: Forbidden");
          },
          downloadViaHybrid: async () => {
            hybridCalls += 1;
          },
        },
      ),
    /403|Forbidden/i,
  );

  assert.deepEqual(builder.input?.postprocess, postprocess);
  assert.equal(hybridCalls, 0);
});

test("split-chapter downloads use a zip filename and report a zip outcome", async () => {
  const builder: { input?: Record<string, unknown> } = {};
  const outcome = await downloadPresetFile(
    {
      videoId: "jNQXAC9IVRw",
      title: "Me at the zoo",
      preset: preset(),
      postprocess: { ...defaultArchivePostprocessOptions(), splitChapters: true },
      onProgress: () => {},
    },
    {
      downloadViaBuilder: async (input) => {
        builder.input = input as unknown as Record<string, unknown>;
      },
    },
  );

  assert.equal(builder.input?.filename, "Me at the zoo - chapters.zip");
  assert.equal(outcome.ext, "zip");
});


test("an exact audio track reaches the builder and blocks the track-blind hybrid fallback", async () => {
  let hybridCalls = 0;
  const builder: { input?: Record<string, unknown> } = {};
  const audioTrack = { language: "fr", ids: { 140: "140-12", 251: "251-4" } };

  await assert.rejects(
    () =>
      downloadPresetFile(
        {
          videoId: "jNQXAC9IVRw",
          title: "Me at the zoo",
          preset: preset(),
          audioTrack,
          onProgress: () => {},
        },
        {
          downloadViaBuilder: async (input) => {
            builder.input = input as unknown as Record<string, unknown>;
            throw new Error("HTTP Error 403: Forbidden");
          },
          downloadViaHybrid: async () => {
            hybridCalls += 1;
          },
        },
      ),
    /403|Forbidden/i,
  );

  assert.deepEqual(builder.input?.audioTrack, audioTrack);
  assert.equal(hybridCalls, 0);
});

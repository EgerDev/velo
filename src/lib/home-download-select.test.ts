import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { downloadHomeMedia } from "./home-download-select.ts";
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

function baseRequest() {
  return {
    videoId: "jNQXAC9IVRw",
    title: "Me at the zoo",
    preset: preset(),
    signedIn: false,
    onProgress: () => {},
  };
}

test("clip downloads pass the exact range to the clip path and never call the full-video downloader", async () => {
  let presetCalled = false;
  const clipInputs: Record<string, unknown>[] = [];
  await downloadHomeMedia(
    { ...baseRequest(), clip: { start: 15.25, end: 75.5 } },
    {
      downloadClip: async (input) => {
        clipInputs.push(input as unknown as Record<string, unknown>);
        return { mode: "merged", itag: 22, ext: "mp4", title: "720p HD" };
      },
      downloadPreset: async () => {
        presetCalled = true;
        return { mode: "merged", itag: 22, ext: "mp4", title: "720p HD" };
      },
    },
  );
  assert.equal(clipInputs[0]?.start, 15.25);
  assert.equal(clipInputs[0]?.end, 75.5);
  assert.equal(presetCalled, false);
});

test("full downloads still use the normal preset downloader", async () => {
  let clipCalled = false;
  let presetCalled = false;
  await downloadHomeMedia(baseRequest(), {
    downloadClip: async () => {
      clipCalled = true;
      return { mode: "merged", itag: 22, ext: "mp4", title: "720p HD" };
    },
    downloadPreset: async () => {
      presetCalled = true;
      return { mode: "merged", itag: 22, ext: "mp4", title: "720p HD" };
    },
  });
  assert.equal(presetCalled, true);
  assert.equal(clipCalled, false);
});

test("the trimmer exposes a real download action, not only a clipboard command", async () => {
  const source = await readFile(new URL("../components/video-panel.tsx", import.meta.url), "utf8");
  assert.match(source, /onDownloadClip/);
  assert.match(source, /Download clip/);
});

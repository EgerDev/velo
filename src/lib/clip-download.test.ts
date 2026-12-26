import assert from "node:assert/strict";
import { test } from "node:test";
import { clipFilename, mediaSectionsFromRange } from "./clip-range.ts";
import { downloadClipFile } from "./clip-download.ts";
import type { PendingSave } from "./builder-save.ts";
import type { VideoPreset } from "./youtube-types.ts";

test("mediaSectionsFromRange requires a complete valid range", () => {
  assert.equal(mediaSectionsFromRange(undefined, undefined), undefined);
  assert.throws(() => mediaSectionsFromRange(10, undefined), /both start and end/);
  assert.throws(() => mediaSectionsFromRange(undefined, 10), /both start and end/);
  assert.throws(() => mediaSectionsFromRange(-1, 10), /Invalid media section/);
  assert.throws(() => mediaSectionsFromRange(20, 10), /Invalid media section/);
  assert.deepEqual(mediaSectionsFromRange(15.25, 75.5), { start: 15.25, end: 75.5 });
});

test("clip filenames carry the exact time range in a filesystem-safe slug", () => {
  assert.equal(
    clipFilename("My: Video / 1", "mp4", { start: 15, end: 75 }),
    "My Video 1 [00m15s-01m15s].mp4",
  );
  assert.equal(
    clipFilename("Fractional", "mp4", { start: 15.34, end: 20.5 }),
    "Fractional [00m15s34-00m20s50].mp4",
  );
});

function mediaResponse(): Response {
  const bytes = new Uint8Array(2048);
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4);
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "video/mp4",
      "content-length": String(bytes.byteLength),
    },
  });
}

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

function pendingSave(): PendingSave {
  return {
    writable: Promise.resolve(null),
    scope: { owner: "test", signal: new AbortController().signal },
    pickerCancelled: () => false,
  };
}

test("downloadClipFile posts the exact clip range once and saves a ranged filename", async () => {
  const calls: Array<{ input: unknown; body: Record<string, unknown> }> = [];
  const saved: Array<{ filename: string; size: number }> = [];
  await downloadClipFile(
    {
      videoId: "jNQXAC9IVRw",
      title: "Me at the zoo",
      preset: preset(),
      start: 15,
      end: 75,
      signedIn: true,
      pendingSave: pendingSave(),
      onProgress: () => {},
    },
    {
      fetchImpl: async (input, init) => {
        calls.push({ input, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return mediaResponse();
      },
      makeHeaders: () => new Headers({ "content-type": "application/json" }),
      cookiesForDownload: () => "SID=test",
      mintPoToken: async () => "pot-token",
      save: async (blob, filename) => {
        saved.push({ filename, size: blob.size });
        return "download";
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.input, "/api/builder");
  assert.equal(calls[0]?.body.start, 15);
  assert.equal(calls[0]?.body.end, 75);
  assert.equal(calls[0]?.body.cookies, "SID=test");
  assert.equal(calls[0]?.body.pot, "pot-token");
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.filename, "Me at the zoo [00m15s-01m15s].mp4");
  assert.equal(saved[0]?.size, 2048);
});

test("downloadClipFile does not fall back to a full-video path after the clip request fails", async () => {
  let calls = 0;
  await assert.rejects(
    downloadClipFile(
      {
        videoId: "jNQXAC9IVRw",
        title: "Me at the zoo",
        preset: preset(),
        start: 15,
        end: 75,
        signedIn: false,
        pendingSave: pendingSave(),
        onProgress: () => {},
      },
      {
        fetchImpl: async () => {
          calls += 1;
          return Response.json({ error: "clip failed" }, { status: 502 });
        },
        makeHeaders: () => new Headers(),
        cookiesForDownload: () => "",
        mintPoToken: async () => "",
        save: async () => "download",
      },
    ),
    /clip failed/,
  );
  assert.equal(calls, 1);
});


test("clip downloads carry the exact audio track to the builder", async () => {
  const bodies: Record<string, unknown>[] = [];
  await downloadClipFile(
    {
      videoId: "jNQXAC9IVRw",
      title: "Me at the zoo",
      preset: { id: "hd", itag: 22, kind: "av", title: "720p", hint: "", ext: "mp4", codec: null, size: null, height: 720, hasAudio: true },
      start: 2,
      end: 8,
      audioTrack: { language: "fr", ids: { 140: "140-12" } },
      onProgress: () => {},
    },
    {
      makeHeaders: () => new Headers(),
      cookiesForDownload: () => "",
      mintPoToken: async () => "",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const blob = new Blob([new Uint8Array(4096)], { type: "video/mp4" });
        return new Response(blob, { status: 200, headers: { "content-type": "video/mp4" } });
      },
      save: async () => "download",
    },
  );
  assert.deepEqual(bodies[0]?.audioTrack, { language: "fr", ids: { 140: "140-12" } });
});

test("clips, full copies, languages, delivered pairs and containers have separate replay identities", async () => {
  const { archivedHistoryArtifact, downloadCacheVariant } = await import("./archive-postprocess.ts");
  const keys = new Set([downloadCacheVariant({ ext: "mp4" }), ""]);
  for (const start of [10, 20]) {
    for (const language of ["en", "de"]) {
      const audioTrack = { language, ids: { 140: "140-2" } };
      const clip = { start, end: start + 5 };
      const target = { ...preset(), exact: true, itag: 299, audioItag: 140 };
      const result = await downloadClipFile({
        videoId: "aaaaaaaaaaa", title: "Fixture", preset: target, ...clip, audioTrack,
        pendingSave: pendingSave(), onProgress() {},
      }, {
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          assert.equal(body.exact, true);
          assert.equal(body.audioItag, 140);
          assert.deepEqual(body.audioTrack, audioTrack);
          const response = mediaResponse();
          response.headers.set("X-Velo-Itag", "299");
          response.headers.set("X-Velo-Height", "720");
          response.headers.set("X-Velo-Audio-Itag", "140");
          const bytes = new Uint8Array(2048);
          bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
          response.headers.set("Content-Type", "video/x-matroska");
          return new Response(bytes, { headers: response.headers });
        },
        makeHeaders: () => new Headers(), cookiesForDownload: () => "", mintPoToken: async () => "",
        save: async (_blob, filename, _pending, cache) => {
          const replay = archivedHistoryArtifact({
            title: "Fixture", lastExt: "mkv", clip, audioTrack, exact: true, audioItag: 140,
            postprocess: { embedMetadata: true },
          });
          assert.equal(filename, replay.filename);
          assert.equal(replay.postprocess, undefined);
          assert.equal(cache?.cacheVariant, replay.cacheVariant);
          assert.equal(cache?.itag, 299);
          keys.add(replay.cacheVariant);
          return "download";
        },
      });
      assert.equal(result.ext, "mkv");
      assert.equal(result.audioItag, 140);
    }
  }
  assert.equal(keys.size, 6);
  assert.notEqual(downloadCacheVariant({ ext: "mp4", audioItag: 140 }), downloadCacheVariant({ ext: "mp4", audioItag: 251 }));
});

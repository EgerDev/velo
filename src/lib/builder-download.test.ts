import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadViaBuilder } from "./builder-download.ts";
import { defaultArchivePostprocessOptions } from "./archive-postprocess.ts";

function mediaResponse() {
  return new Response(new Uint8Array(4096), {
    status: 200,
    headers: { "content-type": "video/mp4", "content-length": "4096" },
  });
}

test("archival downloads send normalized postprocess options only to the server path", async () => {
  const bodies: Record<string, unknown>[] = [];
  let sameHopCalls = 0;
  const saved: { cache?: Record<string, unknown> } = {};
  const postprocess = {
    ...defaultArchivePostprocessOptions(),
    embedMetadata: true,
    embedSubtitles: true,
    subtitleLang: " PT-BR ",
    subtitleAuto: true,
  };

  await downloadViaBuilder(
    {
      videoId: "jNQXAC9IVRw",
      filename: "video.mp4",
      itag: 18,
      postprocess,
    },
    {
      makeHeaders: () => new Headers({ "content-type": "application/json" }),
      mintPoToken: async () => "pot",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return mediaResponse();
      },
      fetchSameHop: async () => {
        sameHopCalls += 1;
        throw new Error("same-hop must not race archival media");
      },
      save: async (_blob, _name, _pending, cache) => {
        saved.cache = cache as unknown as Record<string, unknown>;
        return "download";
      },
    },
  );

  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0]?.postprocess, {
    embedMetadata: true,
    embedChapters: false,
    embedThumbnail: false,
    embedSubtitles: true,
    subtitleLang: "pt-br",
    subtitleAuto: true,
    removeSponsorblock: false,
    splitChapters: false,
  });
  assert.equal(sameHopCalls, 0);
  assert.equal(typeof saved.cache?.cacheVariant, "string");
  assert.notEqual(saved.cache?.cacheVariant, "");
});

test("plain downloads omit postprocess and may still use the same-hop race", async () => {
  const bodies: Record<string, unknown>[] = [];
  let sameHopCalls = 0;
  await downloadViaBuilder(
    { videoId: "jNQXAC9IVRw", filename: "video.mp4", itag: 18 },
    {
      makeHeaders: () => new Headers({ "content-type": "application/json" }),
      mintPoToken: async () => "",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        await new Promise((resolve) => setTimeout(resolve, 30));
        return mediaResponse();
      },
      fetchSameHop: async () => {
        sameHopCalls += 1;
        return new Blob([new Uint8Array(4096)], { type: "video/mp4" });
      },
      save: async () => "download",
    },
  );
  assert.equal(bodies[0]?.postprocess, undefined);
  assert.equal(sameHopCalls, 1);
});


test("audio-track downloads send the selection, skip the same-hop race, and use a track cache variant", async () => {
  const bodies: Record<string, unknown>[] = [];
  let sameHopCalls = 0;
  const saved: { cache?: Record<string, unknown> } = {};
  await downloadViaBuilder(
    {
      videoId: "jNQXAC9IVRw",
      filename: "x.mp4",
      itag: 137,
      audioTrack: { language: "fr", ids: { 140: "140-12", 251: "251-4" } },
    },
    {
      makeHeaders: () => new Headers({ "content-type": "application/json" }),
      mintPoToken: async () => "pot",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return mediaResponse();
      },
      fetchSameHop: async () => {
        sameHopCalls += 1;
        throw new Error("same-hop cannot select audio tracks");
      },
      save: async (_blob, _name, _pending, cache) => {
        saved.cache = cache as unknown as Record<string, unknown>;
        return "download";
      },
    },
  );

  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0]?.audioTrack, { language: "fr", ids: { 140: "140-12", 251: "251-4" } });
  assert.equal(sameHopCalls, 0);
  assert.match(String(saved.cache?.cacheVariant ?? ""), /tr:140-12/);
});

test("downloads without a track selection omit audioTrack from the request body", async () => {
  const bodies: Record<string, unknown>[] = [];
  await downloadViaBuilder(
    { videoId: "jNQXAC9IVRw", filename: "x.mp4", itag: 137 },
    {
      makeHeaders: () => new Headers({ "content-type": "application/json" }),
      mintPoToken: async () => "pot",
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return mediaResponse();
      },
      save: async () => "download",
    },
  );
  assert.equal(bodies.length, 1);
  assert.equal("audioTrack" in (bodies[0] ?? {}), false);
});

test("each independent archive action serializes a valid builder request without active subtitles", async () => {
  const { builderRequestSchema } = await import("./builder-request.ts");
  const switches = ["embedMetadata", "embedChapters", "embedThumbnail", "removeSponsorblock", "splitChapters"] as const;
  for (const key of switches) {
    let accepted = false;
    await downloadViaBuilder({
      videoId: "aaaaaaaaaaa",
      filename: key === "splitChapters" ? "fixture.zip" : "fixture.mp4",
      itag: 18,
      postprocess: { [key]: true, subtitleLang: "en" },
    }, {
      makeHeaders: () => new Headers(),
      mintPoToken: async () => "",
      fetchImpl: async (_, init) => {
        const request = builderRequestSchema.parse(JSON.parse(String(init?.body)));
        assert.equal(request.postprocess?.[key], true);
        assert.equal(request.postprocess?.subtitleLang, null);
        accepted = true;
        const response = mediaResponse();
        if (key === "splitChapters") response.headers.set("content-type", "application/zip");
        return response;
      },
      save: async () => "download",
    });
    assert.equal(accepted, true, key);
  }
});

test("an HLS transport stream cannot win a failed 720p MP4 race", async () => {
  const bytes = new Uint8Array(4096);
  bytes[0] = bytes[188] = bytes[376] = 0x47;
  for (const type of ["video/mp2t", "video/mp4"]) {
    let saved = false;
    await assert.rejects(downloadViaBuilder({
      videoId: "aaaaaaaaaaa", itag: 22, filename: "movie.mp4",
    }, {
      makeHeaders: () => new Headers(),
      mintPoToken: async () => "",
      fetchImpl: async () => { throw new Error("offline"); },
      fetchSameHop: async (opts) => {
        assert.equal(opts.allowHlsFallback, false);
        return new Blob([bytes], { type });
      },
      save: async () => { saved = true; return "download"; },
    }), /transport stream/);
    assert.equal(saved, false);
  }
});

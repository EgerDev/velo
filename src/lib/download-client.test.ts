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
            throw new Error("Unexpected hybrid download");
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
        return { itag: 22, ext: "zip" };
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
            throw new Error("Unexpected hybrid download");
          },
        },
      ),
    /403|Forbidden/i,
  );

  assert.deepEqual(builder.input?.audioTrack, audioTrack);
  assert.equal(hybridCalls, 0);
});

test("raw choices pin both streams and a corrected container reaches the name, cache and History outcome", async () => {
  const { downloadViaBuilder } = await import("./builder-download.ts");
  const { builderRequestSchema } = await import("./builder-request.ts");
  const { formatAsPreset } = await import("./home-format.ts");
  const { ytdlpFormatSelector } = await import("./ytdlp-auth.ts");
  const { ytdlpJsonToFormats } = await import("./ytdlp-formats.ts");
  const formats = ytdlpJsonToFormats([
    { format_id: "299", height: 1080, fps: 60, vcodec: "avc1", ext: "mp4" },
    { format_id: "140-12", language: "fr", acodec: "mp4a", ext: "m4a" },
  ]);
  const raw = formatAsPreset(formats[0]!, formats);
  assert.equal(raw.exact, true);
  assert.equal(raw.formatTrack?.ids[140], "140-12");
  const outcome = await downloadPresetFile({
    title: "Fixture", videoId: "aaaaaaaaaaa", preset: raw, audioTrack: raw.formatTrack,
    onProgress() {},
  }, {
    downloadViaBuilder: (opts) => downloadViaBuilder(opts, {
      makeHeaders: () => new Headers(),
      mintPoToken: async () => "",
      fetchImpl: async (_url, init) => {
        const request = builderRequestSchema.parse(JSON.parse(String(init?.body)));
        assert.equal(ytdlpFormatSelector(
          request.itag, request.audioTrack, request.exact, request.audioItag,
        ), "299+140-12[language=fr]");
        return new Response(new Uint8Array(4096), {
          headers: { "content-type": "video/x-matroska", "X-Velo-Itag": "299", "X-Velo-Audio-Itag": "140" },
        });
      },
      save: async (_blob, name, _pending, cache) => {
        assert.equal(name, "Fixture.mkv");
        assert.equal(cache?.itag, 299);
        assert.match(cache?.cacheVariant ?? "", /v2:mkv.*exact:140.*tr:140-12/);
        return "download";
      },
    }),
  });
  assert.deepEqual(outcome, { mode: "merged", itag: 299, audioItag: 140, ext: "mkv", title: raw.title });
});

test("an exact format mismatch cancels the response and never reaches save or a less precise source", async () => {
  const { downloadViaBuilder } = await import("./builder-download.ts");
  let saved = 0;
  let cancelled = 0;
  let other = 0;
  await assert.rejects(downloadPresetFile({
    title: "Fixture", videoId: "aaaaaaaaaaa", preset: { ...preset(), exact: true }, onProgress() {},
  }, {
    downloadViaBuilder: (opts) => downloadViaBuilder(opts, {
      makeHeaders: () => new Headers(),
      mintPoToken: async () => "",
      fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled++; } }), {
        headers: { "X-Velo-Itag": "18" },
      }),
      fetchSameHop: async () => { other++; throw Error("Unexpected same-hop"); },
      save: async () => { saved++; return "download"; },
    }),
    downloadViaHybrid: async () => { other++; throw Error("Unexpected hybrid"); },
  }), /selected format 22/);
  assert.deepEqual([cancelled, saved, other], [1, 0, 0]);
});

test("only a confirmed automatic fallback records the replacement format", async (t) => {
  const { downloadViaBuilder } = await import("./builder-download.ts");
  const previous = Object.getOwnPropertyDescriptor(globalThis, "confirm");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "confirm", previous);
    else Reflect.deleteProperty(globalThis, "confirm");
  });
  let accept = false;
  let prompts = 0;
  let saved = 0;
  globalThis.confirm = (message) => {
    assert.match(message ?? "", /720p 30 fps · Format 22/);
    prompts++;
    return accept;
  };
  const run = () => downloadPresetFile({
    title: "Fixture", videoId: "aaaaaaaaaaa", preset: { ...preset(), itag: 299 }, onProgress() {},
  }, {
    downloadViaBuilder: (opts) => downloadViaBuilder(opts, {
      makeHeaders: () => new Headers(), mintPoToken: async () => "",
      fetchImpl: async () => new Response(new Uint8Array(4096), {
        headers: { "content-type": "video/mp4", "X-Velo-Itag": "22", "X-Velo-Height": "720", "X-Velo-Fps": "30" },
      }),
      save: async (_blob, _name, _pending, cache) => {
        saved++;
        assert.equal(cache?.itag, 22);
        return "download";
      },
    }),
  });
  await assert.rejects(run(), /aborted/);
  assert.equal(saved, 0);
  accept = true;
  assert.deepEqual(await run(), { mode: "merged", itag: 22, ext: "mp4", title: "720p 30 fps · Format 22" });
  assert.equal(saved, 1);
  assert.equal(prompts, 2);
});

test("paired audio substitutions fail for an exact choice and need confirmation for an automatic one", async () => {
  const { deliveredAudioItag, confirmDeliveredFormat } = await import("./media-name.ts");
  const headers = new Headers({ "X-Velo-Itag": "299", "X-Velo-Audio-Itag": "251" });
  assert.throws(() => deliveredAudioItag(headers, 140, true), /selected audio/);
  assert.throws(() => deliveredAudioItag(new Headers(), 140, true), /selected audio/);
  const audio = deliveredAudioItag(headers, 140, false);
  assert.equal(audio, 251);
  assert.throws(() => confirmDeliveredFormat(headers, 299, 299, 140, audio), { name: "AbortError" });
});

test("an exact 1080p60 stream rejects conflicting height, frame rate and container before saving", async () => {
  const { downloadViaBuilder } = await import("./builder-download.ts");
  const { formatAsPreset } = await import("./home-format.ts");
  const { ytdlpJsonToFormats } = await import("./ytdlp-formats.ts");
  const formats = ytdlpJsonToFormats([
    { format_id: "299", height: 1080, fps: 60, vcodec: "avc1", ext: "mp4" },
    { format_id: "140", acodec: "mp4a", ext: "m4a" },
  ]);
  const raw = formatAsPreset(formats[0]!, formats);
  assert.equal(raw.fps, 60);
  const webm = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);
  const mp4 = Uint8Array.of(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70);
  const names: string[] = [];
  const run = (height: number, fps: number, signature: Uint8Array, mime = "video/mp4") =>
    downloadViaBuilder({ videoId: "aaaaaaaaaaa", filename: "fixture.mp4", preset: raw }, {
      makeHeaders: () => new Headers(),
      mintPoToken: async () => "",
      fetchImpl: async () => {
        const bytes = new Uint8Array(4096);
        bytes.set(signature);
        return new Response(bytes, { headers: {
          "content-type": mime,
          "X-Velo-Itag": "299", "X-Velo-Audio-Itag": "140",
          "X-Velo-Height": String(height), "X-Velo-Fps": String(fps),
        } });
      },
      save: async (_blob, name) => { names.push(name); return "download"; },
    });
  await assert.rejects(run(720, 30, webm), /resolution/);
  await assert.rejects(run(1080, 30, mp4), /frame rate/);
  await assert.rejects(run(1080, 60, webm), /MP4 container/);
  await assert.rejects(run(1080, 60, mp4, "video/webm"), /WEBM container/);
  assert.equal(names.length, 0);
  await run(1080, 59.94, mp4);
  await run(1080, 60, webm, "video/x-matroska");
  assert.deepEqual(names, ["fixture.mp4", "fixture.mkv"]);
});

test("a raw video save pairs with audio the selected dub offers", async () => {
  const { formatAsPreset, pairWithTrack } = await import("./home-format.ts");
  const { ytdlpFormatSelector } = await import("./ytdlp-auth.ts");
  const { ytdlpJsonToFormats } = await import("./ytdlp-formats.ts");
  const formats = ytdlpJsonToFormats([
    { format_id: "299", height: 1080, fps: 60, vcodec: "avc1", ext: "mp4" },
    { format_id: "140", acodec: "mp4a", ext: "m4a" },
  ]);
  const raw = formatAsPreset(formats[0]!, formats);
  assert.equal(raw.audioItag, 140);
  const select = (ids: Record<number, string>, preset = raw) => {
    const track = { language: "de", ids };
    const paired = pairWithTrack(preset, track);
    return ytdlpFormatSelector(paired.itag, track, paired.exact, paired.audioItag);
  };
  assert.equal(select({ 251: "251-3" }), "299+251-3[language=de]");
  assert.equal(select({ 251: "251-3", 140: "140-3" }), "299+140-3[language=de]");
  assert.equal(select({ 249: "249-3", 251: "251-3" }, { ...raw, ext: "webm" }), "299+251-3[language=de]");
  assert.equal(select({ 249: "249-3" }), "299+249-3[language=de]");
  assert.equal(pairWithTrack(raw, null), raw);
  const automatic = { ...raw, exact: false };
  assert.equal(pairWithTrack(automatic, { language: "de", ids: { 251: "251-3" } }), automatic);
});

test("a wrong container loses the hybrid race instead of cancelling a valid route", async () => {
  const { raceMedia } = await import("./hybrid-race.ts");
  const mp4 = new Uint8Array(4096);
  mp4.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
  const good = new Blob([mp4], { type: "video/mp4" });
  const wrong = new Blob([mp4], { type: "video/webm" });
  const steps = ["relay", "ytdlp"].map((id) => ({ id, label: id, status: "pending" as const }));
  const slow = async (signal: AbortSignal) => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    signal.throwIfAborted();
    return good;
  };
  assert.equal(await raceMedia(steps, undefined, [
    { id: "relay", run: async () => wrong }, { id: "ytdlp", run: slow },
  ]), good);
  await assert.rejects(raceMedia(steps, undefined, [{ id: "relay", run: async () => wrong }]));
});

test("the save picker asks for the container the server will merge into", async () => {
  const { savedExt } = await import("./youtube-format.ts");
  const paired = (codec: string, ext: string, audioItag: number, exact = true): VideoPreset =>
    ({ ...preset(), itag: 299, codec, ext, audioItag, exact, streamType: "dash-mux" });
  // Matches yt-dlp's get_compatible_ext for --merge-output-format mp4/mkv.
  assert.equal(savedExt(paired("H.264", "mp4", 140)), "mp4");
  assert.equal(savedExt(paired("AV1", "mp4", 140)), "mp4");
  assert.equal(savedExt(paired("H.264", "mp4", 251)), "mkv");
  assert.equal(savedExt(paired("AV1", "mp4", 251)), "mkv");
  assert.equal(savedExt(paired("VP9", "webm", 251)), "mkv");
  assert.equal(savedExt(paired("VP9", "webm", 140)), "mkv");
  const automatic = paired("H.264", "mp4", 140, false);
  assert.equal(savedExt(automatic, { language: "de", ids: { 251: "251-3" } }), "mkv");
  assert.equal(savedExt(automatic, { language: "de", ids: { 140: "140-3", 251: "251-3" } }), "mp4");
  assert.equal(savedExt(preset()), "mp4");
  assert.equal(savedExt({ ...preset(), kind: "audio", ext: "webm" }), "webm");
});

test("a VP9 save opens the picker with the delivered extension", async (t) => {
  const names: string[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
      names.push(suggestedName);
      return { name: suggestedName, createWritable: async () => ({ write() {}, close() {}, abort() {} }) };
    },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  await downloadPresetFile({
    title: "Fixture", videoId: "aaaaaaaaaaa", onProgress() {},
    preset: { ...preset(), itag: 248, audioItag: 251, codec: "VP9", ext: "webm", streamType: "dash-mux" },
  }, { downloadViaBuilder: async () => ({ itag: 248, audioItag: 251, ext: "mkv" }) });
  assert.deepEqual(names, ["Fixture.mkv"]);
});

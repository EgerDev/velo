import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_MASTERING_PRESETS,
  AUDIO_PROFILES,
  buildAudioArgs,
  estimateOutputBytes,
  formatAudioCliPreview,
  getAudioProfile,
  isLoudnessTarget,
  LOUDNESS_TARGETS,
  loudnormFilter,
  outputExt,
  outputFilename,
  safeAudioStem,
} from "./audio-profiles.ts";

/** Value that follows a flag in an argv, e.g. argAfter(args, "-c:a"). */
function argAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

describe("profile catalog", () => {
  it("exposes unique ids and resolves them", () => {
    const ids = AUDIO_PROFILES.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(getAudioProfile("flac").lossless, true);
    assert.equal(getAudioProfile("mp3_320").lossless, false);
  });

  it("throws on an unknown profile rather than silently defaulting", () => {
    // @ts-expect-error deliberately invalid id
    assert.throws(() => getAudioProfile("mp3_9999"), TypeError);
  });

  it("marks only the copy profile as unfilterable", () => {
    for (const profile of AUDIO_PROFILES) {
      assert.equal(profile.canFilter, profile.id !== "copy", `canFilter wrong for ${profile.id}`);
    }
  });
});

describe("loudness targets", () => {
  it("offers off plus the delivery standards", () => {
    assert.deepEqual(
      LOUDNESS_TARGETS.map((t) => t.lufs),
      [null, -14, -16, -23],
    );
    assert.ok(isLoudnessTarget(-14));
    assert.ok(isLoudnessTarget(null));
    assert.ok(!isLoudnessTarget(-9));
  });

  it("builds a loudnorm filter with true-peak headroom", () => {
    assert.equal(loudnormFilter(-14), "loudnorm=I=-14:TP=-1.5:LRA=11");
  });
});

describe("buildAudioArgs", () => {
  const base = { inputName: "in.m4a", outputName: "out.mp3" } as const;

  it("builds an MP3 320 conversion with input, codec and output", () => {
    const args = buildAudioArgs({ profileId: "mp3_320", ...base });
    assert.deepEqual(args.slice(0, 2), ["-i", "in.m4a"]);
    assert.equal(argAfter(args, "-c:a"), "libmp3lame");
    assert.equal(argAfter(args, "-b:a"), "320k");
    assert.equal(args[args.length - 1], "out.mp3");
    assert.ok(args.includes("-y"), "must overwrite, the FS is reused across runs");
  });

  it("applies a loudness filter when the profile re-encodes", () => {
    const args = buildAudioArgs({ profileId: "mp3_320", ...base, loudnessLufs: -16 });
    assert.equal(argAfter(args, "-af"), "loudnorm=I=-16:TP=-1.5:LRA=11");
  });

  it("drops loudness for a stream copy — a copy cannot be filtered", () => {
    const args = buildAudioArgs({
      profileId: "copy",
      inputName: "in.m4a",
      outputName: "out.m4a",
      loudnessLufs: -14,
    });
    assert.ok(!args.includes("-af"), "copy must not carry a filter");
    assert.equal(argAfter(args, "-c:a"), "copy");
  });

  it("rejects a loudness target that is not one of the offered standards", () => {
    assert.throws(() => buildAudioArgs({ profileId: "mp3_320", ...base, loudnessLufs: -7 }), TypeError);
  });

  it("maps cover art for containers that carry it", () => {
    const args = buildAudioArgs({ profileId: "mp3_320", ...base, coverName: "cover.jpg" });
    assert.deepEqual(args.slice(0, 4), ["-i", "in.m4a", "-i", "cover.jpg"]);
    assert.ok(args.includes("-map") && args.includes("1:v"));
    assert.equal(argAfter(args, "-disposition:v"), "attached_pic");
  });

  it("ignores cover art for containers that do not (wav, opus)", () => {
    for (const id of ["wav24", "opus_192"] as const) {
      const args = buildAudioArgs({
        profileId: id,
        inputName: "in.m4a",
        outputName: `out.${id === "wav24" ? "wav" : "opus"}`,
        coverName: "cover.jpg",
      });
      assert.ok(!args.includes("cover.jpg"), `${id} must not map cover art`);
      assert.ok(args.includes("-vn"), `${id} should drop video streams`);
    }
  });

  it("writes metadata tags only for the fields provided", () => {
    const args = buildAudioArgs({
      profileId: "mp3_320",
      ...base,
      metadata: { title: "Ep 1", artist: "Some Channel", comment: null },
    });
    assert.ok(args.includes("title=Ep 1"));
    assert.ok(args.includes("artist=Some Channel"));
    assert.ok(!args.some((a) => a.startsWith("comment=")));
  });

  it("forces ID3v2.3 for mp3 output so Windows reads the tags", () => {
    assert.equal(argAfter(buildAudioArgs({ profileId: "mp3_320", ...base }), "-id3v2_version"), "3");
    const flac = buildAudioArgs({ profileId: "flac", inputName: "in.m4a", outputName: "out.flac" });
    assert.ok(!flac.includes("-id3v2_version"));
  });

  it("requires input and output names", () => {
    assert.throws(() => buildAudioArgs({ profileId: "flac", inputName: "", outputName: "o.flac" }), TypeError);
  });

  it("supports trim, fades, tempo, voice clarity, silence trim, mono, sample rate, and full ID3 tags", () => {
    const args = buildAudioArgs({
      profileId: "mp3_192",
      inputName: "in.m4a",
      outputName: "out.mp3",
      loudnessLufs: -16,
      metadata: {
        title: "Episode 1",
        artist: "Host",
        album: "Season 2",
        date: "2026",
        track: "1",
        genre: "Podcast",
        comment: "https://youtu.be/abc",
      },
      processing: {
        trimStartSec: 10,
        trimEndSec: 130,
        fadeInSec: 2,
        fadeOutSec: 3,
        tempo: 1.25,
        voiceClarity: true,
        trimSilence: true,
        mono: true,
        sampleRate: 44100,
      },
    });
    assert.equal(argAfter(args, "-ss"), "10");
    assert.equal(argAfter(args, "-to"), "130");
    assert.equal(argAfter(args, "-ac"), "1");
    assert.equal(argAfter(args, "-ar"), "44100");
    const af = argAfter(args, "-af") ?? "";
    assert.ok(af.includes("silenceremove"));
    assert.ok(af.includes("highpass=f=80"));
    assert.ok(af.includes("atempo=1.25"));
    assert.ok(af.includes("afade=t=in:st=0:d=2"));
    assert.ok(af.includes("afade=t=out:st=93:d=3"));
    assert.ok(af.includes("loudnorm=I=-16"));
    assert.ok(args.includes("album=Season 2"));
    assert.ok(args.includes("genre=Podcast"));
  });

  it("offers ALAC, OGG Vorbis, and MP3 192 profiles", () => {
    assert.equal(getAudioProfile("alac").lossless, true);
    assert.equal(getAudioProfile("alac").ext, "m4a");
    assert.equal(getAudioProfile("ogg_q6").ext, "ogg");
    assert.equal(getAudioProfile("mp3_192").ext, "mp3");
  });

  it("normalizes before shifting pitch and compensates tempo across both stage limits", () => {
    for (const sampleRate of [null, 44100, 48000] as const) {
      for (const [pitchSemitones, tempo] of [[3, 1], [-6, 2], [6, 0.5], [3, 1.19]]) {
        const args = buildAudioArgs({
          ...base, profileId: "mp3_320", processing: { sampleRate, pitchSemitones, tempo },
        });
        const filters = argAfter(args, "-af")!.split(",");
        const rate = sampleRate ?? 48000;
        const shifted = Math.round(rate * 2 ** (pitchSemitones / 12));
        assert.deepEqual(filters.slice(0, 3), [`aresample=${rate}`, `asetrate=${shifted}`, `aresample=${rate}`]);
        let speed = shifted / rate;
        for (const filter of filters.slice(3)) {
          assert.match(filter, /^atempo=/);
          const factor = Number(filter.slice("atempo=".length));
          assert.ok(factor >= 0.5 && factor <= 2);
          speed *= factor;
        }
        assert.ok(Math.abs(speed - tempo) < 1e-6, filters.join(","));
      }
    }
  });

  it("supports pitch shift, bass/treble EQ, night compressor, peak limiter, composer tag, and CLI preview", () => {
    const args = buildAudioArgs({
      profileId: "mp3_320",
      inputName: "in.m4a",
      outputName: "out.mp3",
      metadata: { composer: "Composer X" },
      processing: {
        pitchSemitones: 2,
        bassDb: 4,
        trebleDb: -2,
        nightCompressor: true,
        peakNormalize: true,
      },
    });
    const af = argAfter(args, "-af") ?? "";
    assert.ok(af.includes("bass=g=4"));
    assert.ok(af.includes("treble=g=-2"));
    assert.ok(af.includes("asetrate="));
    assert.ok(af.includes("alimiter=limit=0.891"));
    assert.ok(args.includes("composer=Composer X"));
    assert.ok(AUDIO_MASTERING_PRESETS.length >= 5);

    const cli = formatAudioCliPreview({
      profileId: "mp3_320",
      inputName: "input.m4a",
      outputName: "my song.mp3",
    });
    assert.ok(cli.startsWith("ffmpeg "));
    assert.ok(cli.includes('"my song.mp3"'));
  });
});

describe("output naming", () => {
  it("uses the profile extension, and the source extension for copy", () => {
    assert.equal(outputExt(getAudioProfile("flac"), "m4a"), "flac");
    assert.equal(outputExt(getAudioProfile("copy"), "webm"), "webm");
    assert.equal(outputExt(getAudioProfile("copy"), ".M4A"), "m4a");
    // Nonsense source extension falls back rather than producing a broken name.
    assert.equal(outputExt(getAudioProfile("copy"), "not an ext"), "m4a");
  });

  it("sanitizes titles into filesystem-safe stems", () => {
    assert.equal(safeAudioStem("My Show: Ep #1 / Part 2"), "My_Show_Ep_#1_Part_2");
    assert.equal(safeAudioStem("日本語タイトル"), "日本語タイトル");
    assert.equal(safeAudioStem("Мой подкаст"), "Мой_подкаст");
    assert.equal(safeAudioStem("   "), "audio");
    assert.equal(safeAudioStem("a\u0000b/c"), "abc");
    assert.equal(outputFilename("My Show", getAudioProfile("mp3_320"), "m4a"), "My_Show.mp3");
  });
});

describe("estimateOutputBytes", () => {
  it("scales with duration for fixed-rate profiles", () => {
    const tenMin = 600;
    assert.equal(estimateOutputBytes("mp3_320", tenMin), 600 * 40_000);
    assert.ok((estimateOutputBytes("wav24", tenMin) ?? 0) > (estimateOutputBytes("flac", tenMin) ?? 0));
  });

  it("returns null rather than zero when the duration is unknown", () => {
    assert.equal(estimateOutputBytes("mp3_320", null), null);
    assert.equal(estimateOutputBytes("mp3_320", 0), null);
  });

  it("falls back to the source size for a stream copy", () => {
    assert.equal(estimateOutputBytes("copy", 600, 5_000_000), 5_000_000);
    assert.equal(estimateOutputBytes("copy", 600, null), null);
  });
});

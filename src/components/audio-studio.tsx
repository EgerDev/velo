import { copyWithNotice } from "@/lib/clipboard";
import { downloadCacheVariant } from "@/lib/download-variant";
import { useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, Check, ChevronDown, Copy, Download, Loader2, Sliders, Sparkles, Tag, Terminal, X } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatBytes, formatDuration, type VideoPreset } from "@/lib/youtube";
import type { Chapter } from "@/lib/chapters";
import {
  AUDIO_MASTERING_PRESETS,
  AUDIO_PROFILES,
  estimateOutputBytes,
  formatAudioCliPreview,
  getAudioProfile,
  LARGE_OUTPUT_BYTES,
  LOUDNESS_TARGETS,
  outputFilename,
  type AudioMasteringPreset,
  type AudioProfileId,
  type AudioSampleRate,
} from "@/lib/audio-profiles";
import { cropSquareCoverBlob } from "@/lib/contact-sheet";
import { decodeBlobWaveformPeaks, synthesizePreviewPeaks } from "@/lib/audio-waveform";
import { parseClockToken } from "@/lib/media-intelligence";
import { nameForBlob } from "@/lib/media-name";
import { fileBasename } from "@/lib/safe-filename";
import { encodeAudio, isEncoderSupported, preloadEncoder, releaseEncoder, type EncodeProgress } from "@/lib/audio-encoder";
import { beginBuilderSave, discardPendingSave, saveMediaBlob } from "@/lib/builder-save";
import { useCurrentUserState } from "@/lib/auth/use-current-user";

type AudioStudioProps = {
  videoId: string;
  title: string;
  author: string;
  duration: number | null;
  chapters?: Chapter[];
  audioPreset: VideoPreset | null;
};

type Phase =
  | { kind: "idle" }
  | { kind: "fetching"; percent: number; label: string }
  | { kind: "converting"; percent: number; loading?: boolean }
  | { kind: "done"; filename: string; size: number };

/**
 * Re-encode YouTube's audio in the browser: pick a delivery format and a
 * loudness target, and ffmpeg.wasm does the work locally — the audio never
 * goes to a third-party converter.
 */
export function AudioStudio({ videoId, title, author, duration, chapters = [], audioPreset }: AudioStudioProps) {
  // Derived here like SaveStage does — VideoPanel never carried the flag, so
  // the converter fetched anonymously even with a vault jar loaded.
  const { user, isPending } = useCurrentUserState();
  const signedIn = Boolean(user);
  const [profileId, setProfileId] = useState<AudioProfileId>("mp3_320");
  const [loudness, setLoudness] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [showMastering, setShowMastering] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [showCliPreview, setShowCliPreview] = useState(false);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>(() => synthesizePreviewPeaks(videoId, 76));
  const [waveformSource, setWaveformSource] = useState<"preview" | "decoded">("preview");
  const [decodingWave, setDecodingWave] = useState(false);
  const [markerTarget, setMarkerTarget] = useState<"start" | "end">("start");
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Audio Studio Pro mastering controls
  const [trimStartText, setTrimStartText] = useState("");
  const [trimEndText, setTrimEndText] = useState("");
  const [fadeInSec, setFadeInSec] = useState(0);
  const [fadeOutSec, setFadeOutSec] = useState(0);
  const [tempo, setTempo] = useState(1);
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [bassDb, setBassDb] = useState(0);
  const [trebleDb, setTrebleDb] = useState(0);
  const [nightCompressor, setNightCompressor] = useState(false);
  const [peakNormalize, setPeakNormalize] = useState(false);
  const [voiceClarity, setVoiceClarity] = useState(false);
  const [trimSilence, setTrimSilence] = useState(false);
  const [mono, setMono] = useState(false);
  const [sampleRate, setSampleRate] = useState<AudioSampleRate>(null);
  const [squareCoverArt, setSquareCoverArt] = useState(true);

  // Editable ID3 / Vorbis tags
  const [tagTitle, setTagTitle] = useState(title);
  const [tagArtist, setTagArtist] = useState(author);
  const [tagAlbum, setTagAlbum] = useState("");
  const [tagYear, setTagYear] = useState("");
  const [tagTrack, setTagTrack] = useState("");
  const [tagGenre, setTagGenre] = useState("");
  const [tagComposer, setTagComposer] = useState("");
  const [tagComment, setTagComment] = useState(`https://www.youtube.com/watch?v=${videoId}`);

  useEffect(() => {
    setTagTitle(title);
    setTagArtist(author);
    setTagComment(`https://www.youtube.com/watch?v=${videoId}`);
    setWaveformPeaks(synthesizePreviewPeaks(videoId, 76));
    setWaveformSource("preview");
  }, [videoId, title, author]);

  // Draw interactive Canvas Waveform with trim region & chapter markers
  useEffect(() => {
    if (!showMastering) return;
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const totalSec = duration && duration > 0 ? duration : 0;
    const trimStart = parseOptionalTime(trimStartText) ?? 0;
    const trimEnd = parseOptionalTime(trimEndText) ?? totalSec;
    const startFrac = totalSec > 0 ? Math.max(0, Math.min(1, trimStart / totalSec)) : 0;
    const endFrac = totalSec > 0 ? Math.max(startFrac, Math.min(1, trimEnd / totalSec)) : 1;

    // Shaded active trim region
    if (totalSec > 0 && (startFrac > 0 || endFrac < 1)) {
      ctx.fillStyle = "rgba(244, 185, 66, 0.14)";
      ctx.fillRect(startFrac * width, 0, Math.max(2, (endFrac - startFrac) * width), height);
    }

    // Waveform bars
    const barCount = waveformPeaks.length;
    const gap = 2;
    const barW = Math.max(2, (width - gap * (barCount - 1)) / barCount);
    waveformPeaks.forEach((amp, i) => {
      const x = i * (barW + gap);
      const frac = (i + 0.5) / barCount;
      const inRange = frac >= startFrac && frac <= endFrac;
      const barH = Math.max(4, amp * (height - 14));
      const y = (height - barH) / 2;
      ctx.fillStyle = inRange
        ? waveformSource === "decoded"
          ? "#f5b942"
          : "rgba(245, 185, 66, 0.72)"
        : "rgba(161, 161, 170, 0.25)";
      ctx.fillRect(x, y, barW, barH);
    });

    // Chapter vertical tick marks
    if (totalSec > 0 && chapters.length > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
      for (const ch of chapters) {
        const cx = (ch.start / totalSec) * width;
        ctx.fillRect(cx, 0, 1, 8);
      }
    }

    // Start & End handles
    if (totalSec > 0) {
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(Math.max(0, startFrac * width - 1), 0, 2, height);
      ctx.fillStyle = "#f43f5e";
      ctx.fillRect(Math.min(width - 2, endFrac * width - 1), 0, 2, height);
    }
  }, [showMastering, waveformPeaks, waveformSource, trimStartText, trimEndText, duration, chapters]);

  async function decodeCachedWaveform() {
    if (!audioPreset) return;
    setDecodingWave(true);
    try {
      const { getCachedMedia } = await import("@/lib/media-cache");
      const cached = await getCachedMedia(videoId, audioPreset.itag, undefined, downloadCacheVariant({ ext: audioPreset.ext }));
      if (!cached?.blob) {
        toast.info("Save or convert audio once first to cache the blob locally for full Web Audio waveform decoding.");
        return;
      }
      const peaks = await decodeBlobWaveformPeaks(cached.blob, 84);
      if (!peaks) {
        toast.error("Browser could not decode this cached audio container.");
        return;
      }
      setWaveformPeaks(peaks);
      setWaveformSource("decoded");
      toast.success("Decoded real Web Audio waveform from local cache.");
    } finally {
      setDecodingWave(false);
    }
  }

  function applyMasteringPreset(preset: AudioMasteringPreset) {
    setProfileId(preset.profileId);
    setLoudness(preset.loudnessLufs);
    const p = preset.processing;
    setTrimStartText(p.trimStartSec != null ? formatDuration(p.trimStartSec) : "");
    setTrimEndText(p.trimEndSec != null ? formatDuration(p.trimEndSec) : "");
    setFadeInSec(p.fadeInSec ?? 0);
    setFadeOutSec(p.fadeOutSec ?? 0);
    setTempo(p.tempo ?? 1);
    setPitchSemitones(p.pitchSemitones ?? 0);
    setBassDb(p.bassDb ?? 0);
    setTrebleDb(p.trebleDb ?? 0);
    setNightCompressor(Boolean(p.nightCompressor));
    setPeakNormalize(Boolean(p.peakNormalize));
    setVoiceClarity(Boolean(p.voiceClarity));
    setTrimSilence(Boolean(p.trimSilence));
    setMono(Boolean(p.mono));
    setShowMastering(true);
    toast.success(`Applied "${preset.label}" mastering preset.`);
  }

  const abortRef = useRef<AbortController | null>(null);
  const supported = isEncoderSupported();

  function parseOptionalTime(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    return parseClockToken(trimmed);
  }

  // Warm the 32 MB core at the first touch of the panel, while the user is
  // still choosing. Not on mount: opening the audio tab only to save the
  // original track never needs it.
  const warmed = useRef(false);
  function warmEncoder() {
    if (warmed.current) return;
    warmed.current = true;
    void preloadEncoder();
  }
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      // This panel is the core's only user. WASM memory never shrinks, so a
      // long conversion's heap would otherwise stay held for the whole tab.
      releaseEncoder();
    };
  }, []);

  const profile = getAudioProfile(profileId);
  const busy = phase.kind === "fetching" || phase.kind === "converting";
  const estimate = useMemo(
    () => estimateOutputBytes(profileId, duration, audioPreset?.size ?? null),
    [profileId, duration, audioPreset?.size],
  );
  const isLarge = estimate != null && estimate > LARGE_OUTPUT_BYTES;

  const cliPreview = useMemo(() => {
    const outName = outputFilename(tagTitle.trim() || title, profile, audioPreset?.ext ?? "m4a");
    return formatAudioCliPreview({
      profileId,
      inputName: `${videoId}.${audioPreset?.ext ?? "m4a"}`,
      outputName: outName,
      loudnessLufs: loudness,
      coverName: profile.supportsCoverArt ? "cover.png" : null,
      metadata: {
        title: tagTitle.trim() || title,
        artist: tagArtist.trim() || author,
        album: tagAlbum.trim() || null,
        date: tagYear.trim() || null,
        track: tagTrack.trim() || null,
        genre: tagGenre.trim() || null,
        composer: tagComposer.trim() || null,
        comment: tagComment.trim() || null,
      },
      processing: {
        trimStartSec: parseOptionalTime(trimStartText),
        trimEndSec: parseOptionalTime(trimEndText),
        fadeInSec,
        fadeOutSec,
        durationSec: duration,
        tempo,
        pitchSemitones,
        bassDb,
        trebleDb,
        nightCompressor,
        peakNormalize,
        voiceClarity,
        trimSilence,
        mono,
        sampleRate,
      },
    });
  }, [
    tagTitle,
    title,
    profile,
    audioPreset?.ext,
    profileId,
    videoId,
    loudness,
    tagArtist,
    author,
    tagAlbum,
    tagYear,
    tagTrack,
    tagGenre,
    tagComposer,
    tagComment,
    trimStartText,
    trimEndText,
    fadeInSec,
    fadeOutSec,
    duration,
    tempo,
    pitchSemitones,
    bassDb,
    trebleDb,
    nightCompressor,
    peakNormalize,
    voiceClarity,
    trimSilence,
    mono,
    sampleRate,
  ]);

  async function fetchCover(): Promise<Blob | null> {
    if (!profile.supportsCoverArt) return null;
    try {
      const thumbUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      if (squareCoverArt) {
        return await cropSquareCoverBlob(thumbUrl, 600);
      }
      // Through the relay: i.ytimg.com sends no CORS headers of its own.
      const response = await fetch(`/api/relay?url=${encodeURIComponent(thumbUrl)}`);
      if (!response.ok) return null;
      const blob = await response.blob();
      return blob.size > 0 ? blob : null;
    } catch {
      return null; // Cover art is a nicety — never fail the conversion for it.
    }
  }

  async function convert() {
    if (isPending) {
      toast.error("Still checking your session.");
      return;
    }
    if (!audioPreset) {
      toast.error("No audio track available for this video.");
      return;
    }
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;

    // Open the Save picker synchronously with the click. showSaveFilePicker
    // needs the user gesture, and awaiting the fetch/encode first (seconds to
    // minutes) consumes it — the picker would then reject and silently fall back
    // to <a download>, which is exactly the path that misfires in the framed
    // preview. encodeAudio derives result.filename from this same call.
    const outName = outputFilename(title, profile, audioPreset.ext);
    const pending = beginBuilderSave(outName);
    const signal = AbortSignal.any([abort.signal, pending.scope.signal]);
    // The picker created the destination on confirm; release it unless this run
    // writes it, so a cancel or failure leaves no 0-byte file behind.
    let wrote = false;

    try {
      setPhase({ kind: "fetching", percent: 4, label: "Fetching audio" });

      // Reuse a copy already in this browser before hitting YouTube again.
      const { getCachedMedia, putCachedMedia } = await import("@/lib/media-cache");
      const cached = await getCachedMedia(videoId, audioPreset.itag, pending.scope, downloadCacheVariant({ ext: audioPreset.ext })).catch(() => null);
      signal.throwIfAborted();
      let source: Blob;
      // Rows written before conversions stopped being cached can hold the
      // converted file under this key. YouTube only serves these containers.
      if (cached?.blob && /\.(m4a|mp4|webm|mkv)$/i.test(cached.filename)) {
        source = cached.blob;
        setPhase({ kind: "fetching", percent: 40, label: "Using the copy on this device" });
      } else {
        const { cookiesForDownload } = await import("@/lib/cookie-store");
        const { hybridFetchBlob } = await import("@/lib/hybrid-download");
        signal.throwIfAborted();
        source = await hybridFetchBlob({
          videoId,
          itag: audioPreset.itag,
          cookies: cookiesForDownload(signedIn),
          signal,
          onProgress: (label, percent) => {
            if (signal.aborted) return;
            setPhase({ kind: "fetching", percent, label });
          },
        });
        const filename = nameForBlob(`${fileBasename(title)}.${audioPreset.ext}`, source);
        void putCachedMedia(
          {
            videoId,
            itag: audioPreset.itag,
            // The server can answer with another container than the one asked for.
            filename,
            cacheVariant: downloadCacheVariant({ ext: filename.split(".").pop() }),
            blob: source,
          },
          pending.scope,
        ).catch(() => undefined);
      }
      if (signal.aborted) return;

      const cover = await fetchCover();
      if (signal.aborted) return;

      setPhase({ kind: "converting", percent: 0 });
      const trimStartSec = parseOptionalTime(trimStartText);
      const trimEndSec = parseOptionalTime(trimEndText);
      if (trimStartText.trim() && trimStartSec == null) {
        throw new Error("Invalid trim start time. Use MM:SS or seconds.");
      }
      if (trimEndText.trim() && trimEndSec == null) {
        throw new Error("Invalid trim end time. Use MM:SS or seconds.");
      }
      if (trimStartSec != null && trimEndSec != null && trimEndSec <= trimStartSec) {
        throw new Error("Trim end time must be after start time.");
      }

      const result = await encodeAudio({
        source,
        sourceExt: audioPreset.ext,
        profileId,
        loudnessLufs: loudness,
        title: tagTitle.trim() || title,
        cover,
        metadata: {
          title: tagTitle.trim() || title,
          artist: tagArtist.trim() || author,
          album: tagAlbum.trim() || null,
          date: tagYear.trim() || null,
          track: tagTrack.trim() || null,
          genre: tagGenre.trim() || null,
          composer: tagComposer.trim() || null,
          comment: tagComment.trim() || null,
        },
        processing: {
          trimStartSec,
          trimEndSec,
          fadeInSec,
          fadeOutSec,
          durationSec: duration,
          tempo,
          pitchSemitones,
          bassDb,
          trebleDb,
          nightCompressor,
          peakNormalize,
          voiceClarity,
          trimSilence,
          mono,
          sampleRate,
        },
        signal,
        onProgress: (progress: EncodeProgress) => {
          if (signal.aborted) return;
          // "loading" is the one-time ~30 MB engine download: on a slow link it
          // used to sit at "Converting… 0%" looking frozen.
          setPhase({ kind: "converting", percent: progress.percent, loading: progress.stage === "loading" });
        },
      });
      if (signal.aborted) return;

      // Not cached: this key means the original track, and a second conversion
      // would re-encode the first one's output.
      await saveMediaBlob(result.blob, result.filename, pending, undefined, signal);
      wrote = true;
      setPhase({ kind: "done", filename: result.filename, size: result.blob.size });
      toast.success(`Saved ${result.filename}`);
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        setPhase({ kind: "idle" });
        return;
      }
      setPhase({ kind: "idle" });
      toast.error(err instanceof Error ? err.message : "Couldn’t convert that audio.");
    } finally {
      // Covers the three `signal.aborted` early returns above too.
      if (!wrote) void discardPendingSave(pending);
    }
  }

  if (!supported) {
    return (
      <p className="mt-4 rounded-lg border border-border bg-surface p-3 text-xs text-subtle">
        Audio conversion needs WebAssembly, which this browser doesn’t provide. The plain audio
        download above still works.
      </p>
    );
  }

  return (
    <section
      className="mt-5 rounded-xl border border-border bg-surface/70 overflow-hidden"
      aria-label="Audio studio"
      onPointerDownCapture={warmEncoder}
      onFocusCapture={warmEncoder}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-elevated/50 px-3.5 py-2">
        <span className="flex items-center gap-2 font-mono text-xs font-medium uppercase tracking-wide text-muted">
          <AudioLines className="size-3.5 text-subtle" />
          Audio studio
        </span>
        <span className="font-mono text-[10px] text-subtle">converts on this device</span>
      </div>

      <div className="p-3.5 sm:p-4 space-y-4">
        <div>
          <p className="mb-2 font-mono text-[11px] uppercase tracking-wider text-subtle">Format</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {AUDIO_PROFILES.map((option) => {
              const active = option.id === profileId;
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={busy}
                  onClick={() => setProfileId(option.id)}
                  className={cn(
                    "rounded-lg border p-2.5 text-left transition-interactive cursor-pointer disabled:cursor-not-allowed disabled:opacity-60",
                    active
                      ? "border-accent bg-accent/10 ring-1 ring-accent/30"
                      : "border-border bg-elevated/40 hover:border-border-strong hover:bg-elevated",
                  )}
                >
                  <span className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-fg">{option.label}</span>
                    {option.lossless ? (
                      <span className="rounded bg-elevated px-1 py-0.5 font-mono text-[9px] text-subtle">
                        lossless
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-subtle">
                    {option.description}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-2 font-mono text-[11px] uppercase tracking-wider text-subtle">Loudness</p>
          <div className="flex flex-wrap gap-1.5">
            {LOUDNESS_TARGETS.map((target) => {
              const active = target.lufs === loudness;
              const disabled = busy || !profile.canFilter;
              return (
                <button
                  key={String(target.lufs)}
                  type="button"
                  disabled={disabled}
                  title={target.description}
                  onClick={() => setLoudness(target.lufs)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50",
                    active
                      ? "border-accent/40 bg-accent/15 text-accent"
                      : "border-border bg-elevated/60 text-muted hover:text-fg",
                  )}
                >
                  {target.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] text-subtle">
            {profile.canFilter
              ? LOUDNESS_TARGETS.find((t) => t.lufs === loudness)?.description
              : "The original keeps YouTube’s own levels — normalizing would mean re-encoding."}
          </p>
        </div>

        {/* Audio Studio Pro: Mastering, Trim, Fades, Tempo & Sample Rate */}
        <div className="rounded-lg border border-border bg-elevated/30 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowMastering((s) => !s)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-fg hover:bg-elevated/60 transition-colors cursor-pointer"
            aria-expanded={showMastering}
          >
            <span className="flex items-center gap-1.5">
              <Sliders className="size-3.5 text-accent" />
              Mastering, Trim, Fades, Tempo & Voice Enhancer
            </span>
            <ChevronDown className={cn("size-3.5 text-subtle transition-transform", showMastering && "rotate-180")} />
          </button>
          {showMastering ? (
            <div className="space-y-3 border-t border-border p-3 text-xs">
              {/* Interactive Web Audio Canvas Waveform & Click-to-Trim Markers */}
              {duration && duration > 0 ? (
                <div className="space-y-1.5 rounded-lg border border-border/70 bg-surface/80 p-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                      Waveform trim ({waveformSource === "decoded" ? "decoded PCM" : "envelope preview"})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setMarkerTarget("start")}
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer",
                          markerTarget === "start"
                            ? "border-emerald-500/60 bg-success/10 text-success"
                            : "border-border text-muted hover:text-fg",
                        )}
                      >
                        Click sets Start
                      </button>
                      <button
                        type="button"
                        onClick={() => setMarkerTarget("end")}
                        className={cn(
                          "rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer",
                          markerTarget === "end"
                            ? "border-rose-500/60 bg-danger/10 text-danger"
                            : "border-border text-muted hover:text-fg",
                        )}
                      >
                        Click sets End
                      </button>
                      <button
                        type="button"
                        disabled={decodingWave}
                        onClick={() => void decodeCachedWaveform()}
                        className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-accent hover:border-accent/40 cursor-pointer disabled:opacity-50"
                      >
                        {decodingWave ? "Decoding…" : "Decode cached audio"}
                      </button>
                    </div>
                  </div>
                  <canvas
                    ref={waveCanvasRef}
                    width={640}
                    height={64}
                    aria-label="Audio trim waveform canvas"
                    onClick={(e) => {
                      if (!duration || duration <= 0) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                      const sec = Math.round(frac * duration);
                      const setEnd = e.shiftKey || markerTarget === "end";
                      if (setEnd) {
                        setTrimEndText(formatDuration(sec));
                      } else {
                        setTrimStartText(formatDuration(sec));
                      }
                    }}
                    className="h-16 w-full cursor-crosshair rounded bg-elevated/50"
                  />
                  <div className="flex items-center justify-between font-mono text-[10px] text-subtle">
                    <span>0:00</span>
                    <span>
                      Range: {trimStartText || "0:00"} → {trimEndText || formatDuration(duration)} (Shift+click = End)
                    </span>
                    <span>{formatDuration(duration)}</span>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] uppercase text-subtle">Trim start</span>
                  <input
                    type="text"
                    value={trimStartText}
                    onChange={(e) => setTrimStartText(e.target.value)}
                    placeholder="0:00"
                    disabled={busy}
                    className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] uppercase text-subtle">Trim end</span>
                  <input
                    type="text"
                    value={trimEndText}
                    onChange={(e) => setTrimEndText(e.target.value)}
                    placeholder="Full"
                    disabled={busy}
                    className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] uppercase text-subtle">Fade in (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    step={0.5}
                    value={fadeInSec}
                    onChange={(e) => setFadeInSec(Math.max(0, Number(e.target.value) || 0))}
                    disabled={busy || !profile.canFilter}
                    className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block font-mono text-[10px] uppercase text-subtle">Fade out (s)</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    step={0.5}
                    value={fadeOutSec}
                    onChange={(e) => setFadeOutSec(Math.max(0, Number(e.target.value) || 0))}
                    disabled={busy || !profile.canFilter}
                    className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase text-subtle mr-1">Speed:</span>
                  {[0.75, 1, 1.15, 1.25, 1.5, 1.75, 2].map((speed) => (
                    <button
                      key={speed}
                      type="button"
                      disabled={busy || !profile.canFilter}
                      onClick={() => setTempo(speed)}
                      className={cn(
                        "rounded-full border px-2 py-0.5 font-mono text-[10px] cursor-pointer disabled:opacity-50",
                        tempo === speed
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-border bg-surface text-muted hover:text-fg",
                      )}
                    >
                      {speed}×
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase text-subtle">Rate:</span>
                  {([null, 44100, 48000] as const).map((hz) => (
                    <button
                      key={String(hz)}
                      type="button"
                      disabled={busy || !profile.canFilter}
                      onClick={() => setSampleRate(hz)}
                      className={cn(
                        "rounded-full border px-2 py-0.5 font-mono text-[10px] cursor-pointer disabled:opacity-50",
                        sampleRate === hz
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-border bg-surface text-muted hover:text-fg",
                      )}
                    >
                      {hz == null ? "Auto" : `${hz / 1000} kHz`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-3 pt-1">
                <label className="inline-flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={voiceClarity}
                    disabled={busy || !profile.canFilter}
                    onChange={(e) => setVoiceClarity(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>Voice clarity EQ</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nightCompressor}
                    disabled={busy || !profile.canFilter}
                    onChange={(e) => setNightCompressor(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>Night compressor</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={peakNormalize}
                    disabled={busy || !profile.canFilter}
                    onChange={(e) => setPeakNormalize(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>-1 dBTP limiter</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={trimSilence}
                    disabled={busy || !profile.canFilter}
                    onChange={(e) => setTrimSilence(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>Trim leading silence</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mono}
                    disabled={busy || !profile.canFilter}
                    onChange={(e) => setMono(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>Mono downmix</span>
                </label>
              </div>

              {/* 1-Click Mastering Presets + Pitch & 3-Band Tone EQ + Chapter Picker */}
              <div className="space-y-2 border-t border-border/60 pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="flex items-center gap-1 font-mono text-[10px] uppercase text-subtle mr-1">
                    <Sparkles className="size-3 text-accent" />
                    Presets:
                  </span>
                  {AUDIO_MASTERING_PRESETS.map((mp) => (
                    <button
                      key={mp.id}
                      type="button"
                      disabled={busy}
                      title={mp.description}
                      onClick={() => applyMasteringPreset(mp)}
                      className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] text-fg hover:border-accent/50 cursor-pointer disabled:opacity-50"
                    >
                      {mp.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <label className="space-y-1">
                    <span className="flex justify-between font-mono text-[10px] uppercase text-subtle">
                      <span>Pitch shift</span>
                      <span className="text-fg">{pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st</span>
                    </span>
                    <input
                      type="range"
                      min={-6}
                      max={6}
                      step={1}
                      value={pitchSemitones}
                      disabled={busy || !profile.canFilter}
                      onChange={(e) => setPitchSemitones(Number(e.target.value))}
                      className="w-full accent-[var(--accent)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="flex justify-between font-mono text-[10px] uppercase text-subtle">
                      <span>Bass EQ</span>
                      <span className="text-fg">{bassDb > 0 ? `+${bassDb}` : bassDb} dB</span>
                    </span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      value={bassDb}
                      disabled={busy || !profile.canFilter}
                      onChange={(e) => setBassDb(Number(e.target.value))}
                      className="w-full accent-[var(--accent)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="flex justify-between font-mono text-[10px] uppercase text-subtle">
                      <span>Treble EQ</span>
                      <span className="text-fg">{trebleDb > 0 ? `+${trebleDb}` : trebleDb} dB</span>
                    </span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={1}
                      value={trebleDb}
                      disabled={busy || !profile.canFilter}
                      onChange={(e) => setTrebleDb(Number(e.target.value))}
                      className="w-full accent-[var(--accent)]"
                    />
                  </label>
                </div>

                {chapters.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="font-mono text-[10px] uppercase text-subtle">Chapter trim:</span>
                    <select
                      aria-label="Fill trim from chapter"
                      defaultValue=""
                      disabled={busy}
                      onChange={(e) => {
                        const ch = chapters[Number(e.target.value)];
                        if (!ch) return;
                        setTrimStartText(ch.startFormatted);
                        setTrimEndText(formatDuration(ch.end));
                        setTagTitle(ch.title);
                        setTagTrack(String(ch.index + 1));
                        setTagAlbum(title);
                        toast.success(`Loaded chapter "${ch.title}" into trim & ID3 tags.`);
                      }}
                      className="h-7 max-w-xs rounded border border-border bg-surface px-2 text-[11px] text-fg"
                    >
                      <option value="" disabled>Pick chapter to trim & tag…</option>
                      {chapters.map((ch) => (
                        <option key={ch.index} value={ch.index}>
                          {ch.index + 1}. {ch.startFormatted} {ch.title}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* Editable ID3 / Vorbis Tag Editor */}
        <div className="rounded-lg border border-border bg-elevated/30 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowTags((s) => !s)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-fg hover:bg-elevated/60 transition-colors cursor-pointer"
            aria-expanded={showTags}
          >
            <span className="flex items-center gap-1.5">
              <Tag className="size-3.5 text-accent" />
              ID3 / Metadata Tag Editor
            </span>
            <ChevronDown className={cn("size-3.5 text-subtle transition-transform", showTags && "rotate-180")} />
          </button>
          {showTags ? (
            <div className="grid grid-cols-1 gap-2 border-t border-border p-3 text-xs sm:grid-cols-2">
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Title</span>
                <input
                  type="text"
                  value={tagTitle}
                  onChange={(e) => setTagTitle(e.target.value)}
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Artist / Channel</span>
                <input
                  type="text"
                  value={tagArtist}
                  onChange={(e) => setTagArtist(e.target.value)}
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Album</span>
                <input
                  type="text"
                  value={tagAlbum}
                  onChange={(e) => setTagAlbum(e.target.value)}
                  placeholder="Optional album or series"
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Genre</span>
                <input
                  type="text"
                  value={tagGenre}
                  onChange={(e) => setTagGenre(e.target.value)}
                  placeholder="Podcast, Music, Lecture…"
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Year</span>
                <input
                  type="text"
                  value={tagYear}
                  onChange={(e) => setTagYear(e.target.value)}
                  placeholder="2026"
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Track #</span>
                <input
                  type="text"
                  value={tagTrack}
                  onChange={(e) => setTagTrack(e.target.value)}
                  placeholder="1"
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 font-mono text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Composer</span>
                <input
                  type="text"
                  value={tagComposer}
                  onChange={(e) => setTagComposer(e.target.value)}
                  placeholder="Optional composer"
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              <label className="space-y-1">
                <span className="block font-mono text-[10px] uppercase text-subtle">Comment</span>
                <input
                  type="text"
                  value={tagComment}
                  onChange={(e) => setTagComment(e.target.value)}
                  disabled={busy}
                  className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
                />
              </label>
              {profile.supportsCoverArt ? (
                <label className="sm:col-span-2 inline-flex items-center gap-2 pt-1 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={squareCoverArt}
                    disabled={busy}
                    onChange={(e) => setSquareCoverArt(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                  <span>Center-crop cover art to 1:1 square before embedding (Apple Music / Spotify style)</span>
                </label>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Live FFmpeg Filtergraph & CLI Preview */}
        <div className="rounded-lg border border-border bg-elevated/30 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowCliPreview((s) => !s)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-fg hover:bg-elevated/60 transition-colors cursor-pointer"
            aria-expanded={showCliPreview}
          >
            <span className="flex items-center gap-1.5">
              <Terminal className="size-3.5 text-accent" />
              Live FFmpeg Command Preview
            </span>
            <ChevronDown className={cn("size-3.5 text-subtle transition-transform", showCliPreview && "rotate-180")} />
          </button>
          {showCliPreview ? (
            <div className="space-y-2 border-t border-border p-3 text-xs">
              <pre className="overflow-x-auto rounded-md border border-border/60 bg-bg/80 p-2 font-mono text-[10px] text-fg">
                {cliPreview}
              </pre>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[11px]"
                onClick={() => {
                  void copyWithNotice(cliPreview, "Copied Audio Studio FFmpeg command.");
                }}
              >
                <Copy className="size-3" />
                Copy FFmpeg CLI
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
          <p className="font-mono text-[11px] text-subtle">
            {outputFilename(title, profile, audioPreset?.ext ?? "m4a")}
            {estimate != null ? ` · ~${formatBytes(estimate)}` : ""}
          </p>
          <div className="flex items-center gap-2">
            {busy ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-9 text-xs"
                onClick={() => {
                  abortRef.current?.abort();
                  setPhase({ kind: "idle" });
                }}
              >
                <X className="size-3.5 mr-1" />
                Cancel
              </Button>
            ) : null}
            <Button
              size="sm"
              className="h-9 px-3.5 text-xs font-semibold"
              disabled={busy || !audioPreset}
              onClick={() => void convert()}
            >
              {busy ? <Loader2 className="size-3.5 mr-1.5 animate-spin" /> : <Download className="size-3.5 mr-1.5" />}
              {phase.kind === "fetching"
                ? `${phase.label}… ${phase.percent}%`
                : phase.kind === "converting"
                  ? phase.loading
                    ? "Starting converter…"
                    : `Converting… ${phase.percent}%`
                  : `Convert to ${profile.label}`}
            </Button>
          </div>
        </div>

        {isLarge && !busy ? (
          <p className="text-[11px] leading-relaxed text-warn">
            That’s roughly {formatBytes(estimate)} — a long recording in {profile.label} takes a
            while to convert and a lot of disk. {profile.lossless ? "MP3 320 is a fraction of the size." : ""}
          </p>
        ) : null}

        {busy ? (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated" aria-hidden="true">
            <div
              className="h-full rounded-full bg-accent origin-left transition-transform duration-[var(--motion-quick)]"
              style={{
                transform: `scaleX(${Math.max(4, phase.percent) / 100})`,
              }}
            />
          </div>
        ) : null}

        {phase.kind === "done" ? (
          <p className="flex items-center gap-2 text-[11px] text-success">
            <Check className="size-3.5" />
            Saved {phase.filename} · {formatBytes(phase.size)}
          </p>
        ) : null}
      </div>
    </section>
  );
}

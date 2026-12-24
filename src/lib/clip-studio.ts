import type { Chapter } from "./chapters.ts";
import type { SponsorSegment } from "./sponsorblock.ts";

export type ClipRange = {
  start: number;
  end: number;
  label?: string;
};

export type QueuedClip = ClipRange & {
  id: string;
  label: string;
};

export type CleanIntervalsResult = {
  keepRanges: ClipRange[];
  removedSeconds: number;
  removedPercent: number;
  matchedSegments: number;
};

export type FfmpegRecipeKind =
  | "lossless-cut"
  | "lossless-mkv"
  | "social-mp4"
  | "vertical-short"
  | "prores-422"
  | "dnxhr-sq"
  | "gif-preview"
  | "webp-animated"
  | "boomerang"
  | "speed-2x"
  | "extract-audio"
  | "extract-frame";

export type AspectPreset = "original" | "9:16" | "1:1" | "4:5" | "2.39:1";
export type CropAnchor = "center" | "top" | "bottom" | "left" | "right";
export type HwEncoder = "x264" | "videotoolbox" | "nvenc" | "qsv" | "vaapi";

export type FfmpegRecipeOptions = {
  inputFile: string;
  start: number;
  end: number;
  aspect?: AspectPreset;
  cropAnchor?: CropAnchor;
  hwEncoder?: HwEncoder;
  crf?: number;
  fpsCap?: number | null;
  burnSubtitles?: boolean;
  burnTimecode?: boolean;
  audioFadeSec?: number;
  loudnorm?: boolean;
  subtitleFile?: string;
  gifFps?: number;
  gifWidth?: number;
};

export function formatTimeStamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

export function clampClipRange(start: number, end: number, duration: number): ClipRange {
  const max = Math.max(1, Math.floor(duration));
  const s = Math.max(0, Math.min(max - 1, Math.floor(start)));
  const e = Math.max(s + 1, Math.min(max, Math.floor(end)));
  return { start: s, end: e };
}

export function nudgeClipEdge(
  range: ClipRange,
  edge: "start" | "end",
  deltaSec: number,
  duration: number,
): ClipRange {
  if (edge === "start") {
    return clampClipRange(range.start + deltaSec, Math.max(range.end, range.start + deltaSec + 1), duration);
  }
  const nextEnd = Math.max(range.start + 1, range.end + deltaSec);
  return clampClipRange(range.start, nextEnd, duration);
}

export function quickClipPreset(
  kind: "first60" | "middle60" | "last60" | "full",
  duration: number,
): ClipRange {
  const max = Math.max(1, Math.floor(duration));
  if (kind === "full") return { start: 0, end: max };
  if (kind === "first60") return clampClipRange(0, Math.min(60, max), max);
  if (kind === "last60") return clampClipRange(Math.max(0, max - 60), max, max);
  const mid = Math.floor(max / 2);
  return clampClipRange(Math.max(0, mid - 30), Math.min(max, mid + 30), max);
}

export function chapterSpanRange(
  chapters: Chapter[],
  fromIndex: number,
  toIndex: number,
  duration: number,
): ClipRange | null {
  if (!chapters.length) return null;
  const lo = Math.max(0, Math.min(fromIndex, toIndex, chapters.length - 1));
  const hi = Math.max(0, Math.min(Math.max(fromIndex, toIndex), chapters.length - 1));
  const start = chapters[lo].start;
  const end = chapters[hi].end || duration;
  return clampClipRange(start, end, duration);
}

/**
 * Given SponsorBlock segments and the user's selected categories to remove,
 * compute the inverse clean keep-intervals and total time saved.
 */
export function computeCleanIntervals(
  duration: number,
  segments: SponsorSegment[],
  enabledCategories: Set<string>,
): CleanIntervalsResult {
  const total = Math.max(0, Math.floor(duration));
  if (total === 0) {
    return { keepRanges: [], removedSeconds: 0, removedPercent: 0, matchedSegments: 0 };
  }

  const active = segments
    .filter((seg) => enabledCategories.has(seg.category))
    .map((seg) => ({
      start: Math.max(0, Math.min(total, seg.start)),
      end: Math.max(0, Math.min(total, seg.end)),
    }))
    .filter((seg) => seg.end > seg.start)
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const seg of active) {
    const prev = merged[merged.length - 1];
    if (prev && seg.start <= prev.end) {
      prev.end = Math.max(prev.end, seg.end);
    } else {
      merged.push({ ...seg });
    }
  }

  const keepRanges: ClipRange[] = [];
  let cursor = 0;
  let removed = 0;
  for (const cut of merged) {
    removed += cut.end - cut.start;
    if (cut.start > cursor) {
      keepRanges.push({ start: Math.floor(cursor), end: Math.ceil(cut.start) });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (cursor < total) {
    keepRanges.push({ start: Math.floor(cursor), end: total });
  }

  const removedSeconds = Math.round(removed);
  const removedPercent = Math.round((removed / total) * 1000) / 10;
  return {
    keepRanges,
    removedSeconds,
    removedPercent,
    matchedSegments: active.length,
  };
}

/** Build a single yt-dlp command that downloads multiple queued clip ranges in one run. */
export function buildClipBatchYtdlpCommand(videoUrl: string, clips: ClipRange[]): string {
  const safeUrl = videoUrl.replace(/'/g, "'\\''");
  const flags = clips
    .filter((c) => c.end > c.start)
    .map((c) => `--download-sections "*${formatTimeStamp(c.start)}-${formatTimeStamp(c.end)}"`)
    .join(" ");
  if (!flags) return `yt-dlp '${safeUrl}'`;
  return `yt-dlp ${flags} --force-keyframes-at-cuts -o "%(title)s [%(section_start)s-%(section_end)s].%(ext)s" '${safeUrl}'`;
}

/** Convert all parsed YouTube chapters into named queued clips. */
export function chaptersToQueuedClips(chapters: Chapter[], duration: number): QueuedClip[] {
  return chapters
    .map((ch, idx) => {
      const clamped = clampClipRange(ch.start, ch.end || duration, duration);
      return {
        id: `ch-${idx}-${clamped.start}-${clamped.end}`,
        start: clamped.start,
        end: clamped.end,
        label: `${String(idx + 1).padStart(2, "0")} ${ch.title}`,
      };
    })
    .filter((c) => c.end > c.start);
}

/** Auto-slice a range into equal-length N-second short clips (capped for safety). */
export function autoSliceClips(
  startSec: number,
  endSec: number,
  chunkSeconds: number,
  maxClips = 40,
): QueuedClip[] {
  const step = Math.max(5, Math.floor(chunkSeconds));
  const lo = Math.max(0, Math.floor(startSec));
  const hi = Math.max(lo + 1, Math.floor(endSec));
  const out: QueuedClip[] = [];
  for (let cursor = lo, part = 1; cursor < hi && out.length < maxClips; cursor += step, part += 1) {
    const segEnd = Math.min(hi, cursor + step);
    if (segEnd <= cursor) break;
    out.push({
      id: `slice-${part}-${cursor}-${segEnd}`,
      start: cursor,
      end: segEnd,
      label: `Part ${String(part).padStart(2, "0")} (${formatTimeStamp(cursor)}–${formatTimeStamp(segEnd)})`,
    });
  }
  return out;
}

function safeSlug(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9 _-]+/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .slice(0, 48) || "clip";
}

/** Export queued clips as a cross-platform Bash (.sh), PowerShell (.ps1), or JSON cut list. */
export function exportClipBatchScript(
  videoUrl: string,
  clips: QueuedClip[],
  kind: "bash" | "powershell" | "json",
): { content: string; filename: string; mime: string } {
  const valid = clips.filter((c) => c.end > c.start);
  if (kind === "json") {
    return {
      content: JSON.stringify(
        {
          url: videoUrl,
          totalClips: valid.length,
          totalDurationSec: valid.reduce((sum, c) => sum + (c.end - c.start), 0),
          clips: valid.map((c, idx) => ({
            index: idx + 1,
            label: c.label,
            start: c.start,
            end: c.end,
            startFormatted: formatTimeStamp(c.start),
            endFormatted: formatTimeStamp(c.end),
          })),
        },
        null,
        2,
      ),
      filename: "velo-clips-cutlist.json",
      mime: "application/json;charset=utf-8",
    };
  }

  if (kind === "powershell") {
    const psUrl = videoUrl.replace(/'/g, "''");
    const lines = [
      "# Velo Multi-Clip Batch Script (PowerShell)",
      "$ErrorActionPreference = 'Stop'",
      ...valid.map((c, idx) => {
        const out = `${String(idx + 1).padStart(2, "0")}_${safeSlug(c.label)}.%(ext)s`;
        return `yt-dlp --download-sections "*${formatTimeStamp(c.start)}-${formatTimeStamp(c.end)}" --force-keyframes-at-cuts -o "${out}" '${psUrl}'`;
      }),
    ];
    return {
      content: lines.join("\n") + "\n",
      filename: "velo-clips.ps1",
      mime: "text/plain;charset=utf-8",
    };
  }

  const shUrl = videoUrl.replace(/'/g, "'\\''");
  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "# Velo Multi-Clip Batch Script",
    ...valid.map((c, idx) => {
      const out = `${String(idx + 1).padStart(2, "0")}_${safeSlug(c.label)}.%(ext)s`;
      return `yt-dlp --download-sections "*${formatTimeStamp(c.start)}-${formatTimeStamp(c.end)}" --force-keyframes-at-cuts -o "${out}" '${shUrl}'`;
    }),
  ];
  return {
    content: lines.join("\n") + "\n",
    filename: "velo-clips.sh",
    mime: "text/x-shellscript;charset=utf-8",
  };
}

/** Parse a Velo JSON cut-list file back into validated queued clips. */
export function parseClipCutListJson(raw: string, duration: number): QueuedClip[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { clips?: unknown }).clips)
      ? (parsed as { clips: unknown[] }).clips
      : [];
  const out: QueuedClip[] = [];
  arr.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const obj = entry as Record<string, unknown>;
    const start = Number(obj.start);
    const end = Number(obj.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
    const clamped = clampClipRange(start, end, duration);
    const label =
      typeof obj.label === "string" && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Clip ${idx + 1} (${formatTimeStamp(clamped.start)}–${formatTimeStamp(clamped.end)})`;
    out.push({
      id: `imp-${idx}-${clamped.start}-${clamped.end}-${Date.now().toString(36)}`,
      start: clamped.start,
      end: clamped.end,
      label,
    });
  });
  return out.slice(0, 100);
}

/** Reorder a clip in the queue by `delta` (-1 up, +1 down). */
export function moveQueuedClip(clips: QueuedClip[], index: number, delta: -1 | 1): QueuedClip[] {
  const target = index + delta;
  if (index < 0 || index >= clips.length || target < 0 || target >= clips.length) return clips;
  const copy = [...clips];
  const [moved] = copy.splice(index, 1);
  copy.splice(target, 0, moved);
  return copy;
}

/** Duplicate a clip entry immediately after itself with a distinct ID. */
export function duplicateQueuedClip(clips: QueuedClip[], id: string): QueuedClip[] {
  const idx = clips.findIndex((c) => c.id === id);
  if (idx < 0) return clips;
  const src = clips[idx];
  const clone: QueuedClip = {
    ...src,
    id: `${src.id}-copy-${Date.now().toString(36)}`,
    label: `${src.label} (copy)`.slice(0, 80),
  };
  return [...clips.slice(0, idx + 1), clone, ...clips.slice(idx + 1)];
}

function cropOffsetExpr(anchor: CropAnchor | undefined): { x: string; y: string } {
  switch (anchor) {
    case "left":
      return { x: "0", y: "(ih-oh)/2" };
    case "right":
      return { x: "iw-ow", y: "(ih-oh)/2" };
    case "top":
      return { x: "(iw-ow)/2", y: "0" };
    case "bottom":
      return { x: "(iw-ow)/2", y: "ih-oh" };
    case "center":
    default:
      return { x: "(iw-ow)/2", y: "(ih-oh)/2" };
  }
}

function aspectFilter(aspect: AspectPreset | undefined, anchor: CropAnchor | undefined): string | null {
  const { x, y } = cropOffsetExpr(anchor);
  switch (aspect) {
    case "9:16":
      return `crop=ih*9/16:ih:${x}:${y},scale=1080:1920`;
    case "1:1":
      return `crop=min(iw\\,ih):min(iw\\,ih):${x}:${y},scale=1080:1080`;
    case "4:5":
      return `crop=ih*4/5:ih:${x}:${y},scale=1080:1350`;
    case "2.39:1":
      return `crop=iw:iw/2.39:${x}:${y}`;
    default:
      return null;
  }
}

function videoEncoderArgs(hw: HwEncoder | undefined, crf: number): string {
  const q = Math.max(14, Math.min(32, Math.round(crf)));
  switch (hw) {
    case "videotoolbox": {
      const vtQ = Math.max(35, Math.min(90, Math.round(100 - q * 1.8)));
      return `-c:v h264_videotoolbox -q:v ${vtQ} -pix_fmt yuv420p`;
    }
    case "nvenc":
      return `-c:v h264_nvenc -preset p4 -cq ${q} -pix_fmt yuv420p`;
    case "qsv":
      return `-c:v h264_qsv -global_quality ${q} -pix_fmt nv12`;
    case "vaapi":
      return `-c:v h264_vaapi -qp ${q}`;
    case "x264":
    default:
      return `-c:v libx264 -preset fast -crf ${q} -pix_fmt yuv420p`;
  }
}

/** Build copy-ready FFmpeg recipes for common post-download transformations. */
export function buildFfmpegRecipe(
  recipe: FfmpegRecipeKind,
  opts: FfmpegRecipeOptions,
): { label: string; description: string; command: string } {
  const src = opts.inputFile.replace(/"/g, '\\"');
  const ss = formatTimeStamp(opts.start);
  const to = formatTimeStamp(opts.end);
  const dur = Math.max(1, Math.floor(opts.end - opts.start));
  const subFile = (opts.subtitleFile || "captions.srt").replace(/[':\\]/g, "\\$&");
  const vfParts: string[] = [];
  const crop = aspectFilter(opts.aspect, opts.cropAnchor);
  if (crop) vfParts.push(crop);
  if (opts.fpsCap && opts.fpsCap > 0) vfParts.push(`fps=${Math.round(opts.fpsCap)}`);
  if (opts.burnSubtitles) vfParts.push(`subtitles='${subFile}'`);
  if (opts.burnTimecode) {
    vfParts.push("drawtext=text='%{pts\\:hms}':x=24:y=24:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.55");
  }
  const vfArg = vfParts.length ? ` -vf "${vfParts.join(",")}"` : "";

  const afParts: string[] = [];
  const fade = typeof opts.audioFadeSec === "number" && opts.audioFadeSec > 0 ? Math.min(5, opts.audioFadeSec) : 0;
  if (fade > 0) {
    const fadeOutStart = Math.max(0, dur - fade);
    afParts.push(`afade=t=in:st=0:d=${fade}`, `afade=t=out:st=${fadeOutStart}:d=${fade}`);
  }
  if (opts.loudnorm) afParts.push("loudnorm=I=-14:TP=-1:LRA=11");
  const afArg = afParts.length ? ` -af "${afParts.join(",")}"` : "";

  const enc = videoEncoderArgs(opts.hwEncoder, opts.crf ?? 20);
  const gifFps = Math.max(5, Math.min(30, Math.round(opts.gifFps ?? 12)));
  const gifWidth = Math.max(240, Math.min(960, Math.round(opts.gifWidth ?? 540)));

  switch (recipe) {
    case "lossless-cut":
      return {
        label: "Lossless MP4 cut",
        description: "Instant remux cut without re-encoding video or audio.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}" -c copy "clip_${opts.start}-${opts.end}.mp4"`,
      };
    case "lossless-mkv":
      return {
        label: "Lossless MKV archive",
        description: "Preserves VP9/AV1, Opus audio, chapters & subtitle streams inside Matroska.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}" -map 0 -c copy "archive_${opts.start}-${opts.end}.mkv"`,
      };
    case "social-mp4":
      return {
        label: "Social MP4 (H.264 + AAC)",
        description: "Frame-accurate re-encode with aspect crop, hardware acceleration, audio polish & captions.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}"${vfArg}${afArg} ${enc} -c:a aac -b:a 192k -movflags +faststart "social_${opts.start}-${opts.end}.mp4"`,
      };
    case "vertical-short": {
      const shortCrop = aspectFilter("9:16", opts.cropAnchor) ?? "crop=ih*9/16:ih,scale=1080:1920";
      const shortParts = [
        shortCrop,
        ...(opts.fpsCap && opts.fpsCap > 0 ? [`fps=${Math.round(opts.fpsCap)}`] : []),
        ...(opts.burnSubtitles ? [`subtitles='${subFile}'`] : []),
        ...(opts.burnTimecode ? ["drawtext=text='%{pts\\:hms}':x=24:y=24:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.55"] : []),
      ];
      return {
        label: "9:16 Vertical Short / Reel",
        description: "Anchored 1080×1920 vertical crop for Shorts/Reels/TikTok (max 60s).",
        command: `ffmpeg -ss ${ss} -t ${Math.min(60, dur)} -i "${src}" -vf "${shortParts.join(",")}"${afArg} ${enc} -c:a aac -b:a 160k -movflags +faststart "short_${opts.start}-${opts.end}.mp4"`,
      };
    }
    case "prores-422":
      return {
        label: "Apple ProRes 422 (.mov)",
        description: "Intra-frame NLE editing mezzanine for Final Cut Pro, Premiere, and DaVinci Resolve.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}"${vfArg} -c:v prores_ks -profile:v 2 -pix_fmt yuv422p10le -c:a pcm_s16le "edit_${opts.start}-${opts.end}_prores.mov"`,
      };
    case "dnxhr-sq":
      return {
        label: "Avid DNxHR SQ (.mov)",
        description: "Cross-platform NLE editing proxy ideal for Windows/Linux Resolve & Media Composer.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}"${vfArg} -c:v dnxhd -profile:v dnxhr_sq -pix_fmt yuv422p -c:a pcm_s16le "edit_${opts.start}-${opts.end}_dnxhr.mov"`,
      };
    case "gif-preview":
      return {
        label: "High-quality palette GIF",
        description: `2-pass palettegen GIF at ${gifFps}fps and ${gifWidth}px wide for docs or chat.`,
        command: `ffmpeg -ss ${ss} -t ${Math.min(15, dur)} -i "${src}" -vf "fps=${gifFps},scale=${gifWidth}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" "clip_${opts.start}-${opts.end}.gif"`,
      };
    case "webp-animated":
      return {
        label: "Animated WebP Loop",
        description: `Compact modern animated WebP (${gifFps}fps, ${gifWidth}px) — ~50% smaller than GIF.`,
        command: `ffmpeg -ss ${ss} -t ${Math.min(15, dur)} -i "${src}" -vf "fps=${gifFps},scale=${gifWidth}:-1:flags=lanczos" -c:v libwebp -lossless 0 -q:v 75 -loop 0 -an "clip_${opts.start}-${opts.end}.webp"`,
      };
    case "boomerang":
      return {
        label: "Seamless Boomerang Loop",
        description: "Plays the clip forward then smoothly reverses it for seamless social loops.",
        command: `ffmpeg -ss ${ss} -t ${Math.min(8, dur)} -i "${src}" -filter_complex "[0:v]split[f][r];[r]reverse[rev];[f][rev]concat=n=2:v=1:a=0[v]" -map "[v]" ${enc} "boomerang_${opts.start}-${opts.end}.mp4"`,
      };
    case "speed-2x":
      return {
        label: "2× Timelapse Speed-Up",
        description: "Doubles video and audio playback speed cleanly for tutorials and demos.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}" -filter_complex "[0:v]setpts=0.5*PTS${vfParts.length ? `,${vfParts.join(",")}` : ""}[v];[0:a]atempo=2.0${afParts.length ? `,${afParts.join(",")}` : ""}[a]" -map "[v]" -map "[a]" ${enc} -c:a aac -b:a 192k "fast2x_${opts.start}-${opts.end}.mp4"`,
      };
    case "extract-audio":
      return {
        label: "Extract lossless WAV slice",
        description: "Exports the selected range as uncompressed 48kHz PCM WAV.",
        command: `ffmpeg -ss ${ss} -to ${to} -i "${src}" -vn${afArg} -ar 48000 -ac 2 -c:a pcm_s16le "audio_${opts.start}-${opts.end}.wav"`,
      };
    case "extract-frame":
      return {
        label: "Extract PNG frame at start",
        description: "Captures a full-resolution lossless PNG still at the clip start time.",
        command: `ffmpeg -ss ${ss} -i "${src}" -frames:v 1 -q:v 1 "frame_${opts.start}.png"`,
      };
  }
}

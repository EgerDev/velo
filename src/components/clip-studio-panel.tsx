import { copyWithNotice } from "@/lib/clipboard";
import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, CopyPlus, Download, Film, ListPlus, Plus, Scissors, Share2, Trash2, Upload } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import type { Chapter } from "@/lib/chapters";
import {
  autoSliceClips,
  buildClipBatchYtdlpCommand,
  buildFfmpegRecipe,
  chapterSpanRange,
  chaptersToQueuedClips,
  computeCleanIntervals,
  duplicateQueuedClip,
  exportClipBatchScript,
  formatTimeStamp,
  moveQueuedClip,
  nudgeClipEdge,
  parseClipCutListJson,
  quickClipPreset,
  type AspectPreset,
  type CropAnchor,
  type FfmpegRecipeKind,
  type HwEncoder,
  type QueuedClip,
} from "@/lib/clip-studio";
import { downloadTextFile } from "@/lib/download-file";
import type { SponsorSegment } from "@/lib/sponsorblock";
import { buildVeloDeepLink, canonicalizeYoutubeUrl, formatVideoCitation, type CitationStyle } from "@/lib/url-tools";
import { cn } from "@/lib/utils";
import type { ResolvedVideo, VideoPreset } from "@/lib/youtube";

const RECIPES: FfmpegRecipeKind[] = [
  "lossless-cut",
  "lossless-mkv",
  "social-mp4",
  "vertical-short",
  "prores-422",
  "dnxhr-sq",
  "gif-preview",
  "webp-animated",
  "boomerang",
  "speed-2x",
  "extract-audio",
  "extract-frame",
];

const ASPECT_PRESETS: Array<{ id: AspectPreset; label: string }> = [
  { id: "original", label: "Original" },
  { id: "9:16", label: "9:16 Shorts" },
  { id: "1:1", label: "1:1 Square" },
  { id: "4:5", label: "4:5 Portrait" },
  { id: "2.39:1", label: "2.39:1 Cinema" },
];

const CROP_ANCHORS: Array<{ id: CropAnchor; label: string }> = [
  { id: "center", label: "Center" },
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
  { id: "left", label: "Left" },
  { id: "right", label: "Right" },
];

const HW_ENCODERS: Array<{ id: HwEncoder; label: string }> = [
  { id: "x264", label: "CPU (libx264)" },
  { id: "videotoolbox", label: "Apple Silicon" },
  { id: "nvenc", label: "NVIDIA NVENC" },
  { id: "qsv", label: "Intel QSV" },
  { id: "vaapi", label: "Linux VAAPI" },
];

const SPONSOR_CATEGORIES = [
  { id: "sponsor", label: "Sponsor" },
  { id: "selfpromo", label: "Self-promo" },
  { id: "intro", label: "Intro" },
  { id: "outro", label: "Outro" },
  { id: "interaction", label: "Interaction" },
  { id: "filler", label: "Filler" },
];

export function ClipStudioExtras(props: {
  video: ResolvedVideo;
  selected: VideoPreset | null;
  chapters: Chapter[];
  segments: SponsorSegment[];
  startSec: number;
  endSec: number;
  downloading: boolean;
  onRangeChange: (start: number, end: number) => void;
  onDownloadClip: (range: { start: number; end: number }) => void;
}) {
  const duration = Math.max(1, props.video.duration ?? Math.max(props.endSec, 60));
  const [clipQueue, setClipQueue] = useState<QueuedClip[]>([]);
  const [fromChapter, setFromChapter] = useState(0);
  const [toChapter, setToChapter] = useState(0);
  const [recipeKind, setRecipeKind] = useState<FfmpegRecipeKind>("lossless-cut");
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>("original");
  const [cropAnchor, setCropAnchor] = useState<CropAnchor>("center");
  const [hwEncoder, setHwEncoder] = useState<HwEncoder>("x264");
  const [crf, setCrf] = useState(20);
  const [fpsCap, setFpsCap] = useState<number>(0);
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [burnTimecode, setBurnTimecode] = useState(false);
  const [audioFadeSec, setAudioFadeSec] = useState(0);
  const [loudnorm, setLoudnorm] = useState(false);
  const [gifFps, setGifFps] = useState(12);
  const [gifWidth, setGifWidth] = useState(540);
  const [citationStyle, setCitationStyle] = useState<CitationStyle>("markdown");
  const [enabledCats, setEnabledCats] = useState<string[]>(["sponsor", "selfpromo", "intro", "outro"]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const jsonImportRef = useRef<HTMLInputElement>(null);

  const totalQueuedSec = useMemo(
    () => clipQueue.reduce((sum, c) => sum + Math.max(0, c.end - c.start), 0),
    [clipQueue],
  );

  const cleanResult = useMemo(
    () => computeCleanIntervals(duration, props.segments, new Set(enabledCats)),
    [duration, props.segments, enabledCats],
  );

  const recipe = useMemo(
    () =>
      buildFfmpegRecipe(recipeKind, {
        inputFile: `${props.video.id}.${props.selected?.ext ?? "mp4"}`,
        start: props.startSec,
        end: props.endSec,
        aspect: aspectPreset,
        cropAnchor,
        hwEncoder,
        crf,
        fpsCap: fpsCap > 0 ? fpsCap : null,
        burnSubtitles,
        burnTimecode,
        audioFadeSec,
        loudnorm,
        subtitleFile: `${props.video.id}.srt`,
        gifFps,
        gifWidth,
      }),
    [
      recipeKind,
      props.video.id,
      props.selected?.ext,
      props.startSec,
      props.endSec,
      aspectPreset,
      cropAnchor,
      hwEncoder,
      crf,
      fpsCap,
      burnSubtitles,
      burnTimecode,
      audioFadeSec,
      loudnorm,
      gifFps,
      gifWidth,
    ],
  );

  const shareText = useMemo(
    () => formatVideoCitation(props.video, citationStyle, props.startSec > 0 ? props.startSec : null),
    [props.video, citationStyle, props.startSec],
  );

  const startPct = Math.min(100, Math.max(0, (props.startSec / duration) * 100));
  const endPct = Math.min(100, Math.max(startPct, (props.endSec / duration) * 100));

  async function copyWithFeedback(id: string, text: string, message: string) {
    if (!await copyWithNotice(text, message)) return;
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  }

  function addCurrentToQueue() {
    if (props.endSec <= props.startSec) {
      toast.error("Set an end time after the start time.");
      return;
    }
    const label = `${formatTimeStamp(props.startSec)} – ${formatTimeStamp(props.endSec)}`;
    setClipQueue((prev) => [
      ...prev,
      { id: `${props.startSec}-${props.endSec}-${Date.now().toString(36)}`, start: props.startSec, end: props.endSec, label },
    ]);
    toast.success(`Added clip ${label} to clip queue.`);
  }

  function toggleCategory(cat: string) {
    setEnabledCats((prev) => (prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]));
  }

  return (
    <div className="mt-4 space-y-4 border-t border-border/60 pt-4">
      {/* Interactive Visual Timeline Scrubber */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-mono uppercase tracking-wider text-subtle">Visual timeline scrubber</span>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["first60", "First 60s"],
                ["middle60", "Middle 60s"],
                ["last60", "Last 60s"],
                ["full", "Full"],
              ] as const
            ).map(([preset, label]) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  const next = quickClipPreset(preset, duration);
                  props.onRangeChange(next.start, next.end);
                }}
                className="rounded-full border border-border bg-elevated/60 px-2 py-0.5 font-mono text-[10px] text-muted hover:text-fg hover:border-accent/40 cursor-pointer"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative h-7 rounded-lg border border-border bg-elevated/60 overflow-hidden">
          {/* SponsorBlock visual bands */}
          {props.segments.map((seg) => {
            const left = Math.max(0, Math.min(100, (seg.start / duration) * 100));
            const width = Math.max(0.6, Math.min(100 - left, ((seg.end - seg.start) / duration) * 100));
            return (
              <div
                key={seg.uuid}
                style={{ left: `${left}%`, width: `${width}%` }}
                className="absolute inset-y-0 bg-warn/35 pointer-events-none"
                title={`${seg.label}: ${formatTimeStamp(seg.start)}–${formatTimeStamp(seg.end)}`}
              />
            );
          })}
          {/* Chapter tick marks */}
          {props.chapters.map((ch) => (
            <div
              key={ch.index}
              style={{ left: `${Math.min(100, (ch.start / duration) * 100)}%` }}
              className="absolute inset-y-0 w-px bg-fg/35 pointer-events-none"
              title={`${ch.startFormatted} ${ch.title}`}
            />
          ))}
          {/* Active clip highlight */}
          <div
            style={{ left: `${startPct}%`, width: `${Math.max(1, endPct - startPct)}%` }}
            className="absolute inset-y-0 bg-accent/25 border-x-2 border-accent pointer-events-none"
          />
        </div>

        {/* Dual sliders + fine nudge controls */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="text-muted">Start: {formatTimeStamp(props.startSec)}</span>
              <div className="flex gap-1">
                {[-5, -1, 1, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    onClick={() => {
                      const next = nudgeClipEdge({ start: props.startSec, end: props.endSec }, "start", delta, duration);
                      props.onRangeChange(next.start, next.end);
                    }}
                    className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:text-fg cursor-pointer"
                  >
                    {delta > 0 ? `+${delta}s` : `${delta}s`}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="range"
              aria-label="Clip start slider"
              min={0}
              max={Math.max(1, duration - 1)}
              value={Math.min(props.startSec, duration - 1)}
              onChange={(e) => {
                const s = Number(e.target.value);
                props.onRangeChange(s, Math.max(s + 1, props.endSec));
              }}
              className="w-full accent-[var(--accent)]"
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="text-muted">End: {formatTimeStamp(props.endSec)}</span>
              <div className="flex gap-1">
                {[-5, -1, 1, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    onClick={() => {
                      const next = nudgeClipEdge({ start: props.startSec, end: props.endSec }, "end", delta, duration);
                      props.onRangeChange(next.start, next.end);
                    }}
                    className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:text-fg cursor-pointer"
                  >
                    {delta > 0 ? `+${delta}s` : `${delta}s`}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="range"
              aria-label="Clip end slider"
              min={1}
              max={duration}
              value={Math.max(props.startSec + 1, Math.min(props.endSec, duration))}
              onChange={(e) => {
                const en = Number(e.target.value);
                props.onRangeChange(Math.min(props.startSec, en - 1), en);
              }}
              className="w-full accent-[var(--accent)]"
            />
          </div>
        </div>
      </div>

      {/* Chapter-to-Chapter Span Selector */}
      {props.chapters.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-elevated/30 p-2.5 text-xs">
          <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">Chapter span:</span>
          <select
            aria-label="From chapter"
            value={fromChapter}
            onChange={(e) => setFromChapter(Number(e.target.value))}
            className="h-7 max-w-44 rounded border border-border bg-elevated px-2 text-[11px] text-fg"
          >
            {props.chapters.map((ch) => (
              <option key={ch.index} value={ch.index}>
                {ch.startFormatted} {ch.title}
              </option>
            ))}
          </select>
          <span className="text-subtle">to</span>
          <select
            aria-label="To chapter"
            value={toChapter}
            onChange={(e) => setToChapter(Number(e.target.value))}
            className="h-7 max-w-44 rounded border border-border bg-elevated px-2 text-[11px] text-fg"
          >
            {props.chapters.map((ch) => (
              <option key={ch.index} value={ch.index}>
                {ch.startFormatted} {ch.title}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 text-[11px]"
            onClick={() => {
              const span = chapterSpanRange(props.chapters, fromChapter, toChapter, duration);
              if (span) props.onRangeChange(span.start, span.end);
            }}
          >
            Apply span
          </Button>
        </div>
      ) : null}

      {/* Multi-Clip Queue Builder */}
      <div className="rounded-xl border border-border bg-elevated/30 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            <ListPlus className="size-3.5 text-accent" />
            Multi-clip queue ({clipQueue.length}
            {totalQueuedSec > 0 ? ` · ${formatTimeStamp(totalQueuedSec)}` : ""})
          </span>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" variant="secondary" size="sm" className="h-7 gap-1 text-[11px]" onClick={addCurrentToQueue}>
              <Plus className="size-3" />
              Queue range
            </Button>
            {props.chapters.length > 1 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-[11px]"
                onClick={() => {
                  const next = chaptersToQueuedClips(props.chapters, duration);
                  setClipQueue(next);
                  toast.success(`Loaded all ${next.length} chapters into clip queue.`);
                }}
              >
                Split {props.chapters.length} chapters
              </Button>
            ) : null}
            {[30, 60].map((sec) => (
              <Button
                key={sec}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 font-mono text-[10px]"
                onClick={() => {
                  const next = autoSliceClips(props.startSec, props.endSec, sec);
                  setClipQueue(next);
                  toast.success(`Sliced into ${next.length} × ${sec}s clip(s).`);
                }}
              >
                Auto {sec}s
              </Button>
            ))}
            <input
              ref={jsonImportRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void f.text().then((raw) => {
                    const loaded = parseClipCutListJson(raw, duration);
                    if (loaded.length === 0) {
                      toast.error("No valid clips found in that JSON cut list.");
                      return;
                    }
                    setClipQueue(loaded);
                    toast.success(`Imported ${loaded.length} clip(s) from JSON cut list.`);
                  });
                }
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-[10px]"
              onClick={() => jsonImportRef.current?.click()}
            >
              <Upload className="size-3" />
              Import .JSON
            </Button>
            {clipQueue.length > 0 ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 text-[11px]"
                  onClick={() =>
                    copyWithFeedback(
                      "batch-clip-cmd",
                      buildClipBatchYtdlpCommand(props.video.url, clipQueue),
                      "Multi-clip yt-dlp command copied.",
                    )
                  }
                >
                  {copiedId === "batch-clip-cmd" ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
                  Copy yt-dlp
                </Button>
                {(
                  [
                    ["bash", ".SH"],
                    ["powershell", ".PS1"],
                    ["json", ".JSON"],
                  ] as const
                ).map(([fmt, label]) => (
                  <Button
                    key={fmt}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 font-mono text-[10px]"
                    onClick={() => {
                      const out = exportClipBatchScript(props.video.url, clipQueue, fmt);
                      downloadTextFile(out.content, out.filename, out.mime);
                      toast.success(`Downloaded ${out.filename}`);
                    }}
                  >
                    {label}
                  </Button>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] text-subtle hover:text-danger"
                  onClick={() => setClipQueue([])}
                >
                  Clear
                </Button>
              </>
            ) : null}
          </div>
        </div>
        {clipQueue.length > 0 ? (
          <ul className="space-y-1">
            {clipQueue.map((item, idx) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface/60 px-2.5 py-1.5 text-xs"
              >
                <input
                  type="text"
                  value={item.label}
                  aria-label={`Clip ${idx + 1} label`}
                  onChange={(e) => {
                    const val = e.target.value;
                    setClipQueue((prev) => prev.map((c) => (c.id === item.id ? { ...c, label: val } : c)));
                  }}
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-fg focus:outline-none focus:underline"
                />
                <span className="shrink-0 font-mono text-[10px] text-subtle">
                  {formatTimeStamp(item.start)}–{formatTimeStamp(item.end)} ({Math.max(1, item.end - item.start)}s)
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1 text-subtle hover:text-fg"
                    disabled={idx === 0}
                    aria-label="Move clip up"
                    onClick={() => setClipQueue((prev) => moveQueuedClip(prev, idx, -1))}
                  >
                    <ArrowUp className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1 text-subtle hover:text-fg"
                    disabled={idx === clipQueue.length - 1}
                    aria-label="Move clip down"
                    onClick={() => setClipQueue((prev) => moveQueuedClip(prev, idx, 1))}
                  >
                    <ArrowDown className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1 text-subtle hover:text-fg"
                    aria-label="Duplicate clip"
                    title="Duplicate clip"
                    onClick={() => setClipQueue((prev) => duplicateQueuedClip(prev, item.id))}
                  >
                    <CopyPlus className="size-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-6 gap-1 px-2 text-[10px]"
                    disabled={props.downloading}
                    onClick={() => props.onDownloadClip({ start: item.start, end: item.end })}
                  >
                    <Download className="size-3" />
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-subtle hover:text-danger"
                    aria-label="Remove queued clip"
                    onClick={() => setClipQueue((prev) => prev.filter((c) => c.id !== item.id))}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {/* SponsorBlock Category Filter & Auto-Clean Cut List */}
      {props.segments.length > 0 ? (
        <div className="rounded-xl border border-border bg-elevated/30 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
              SponsorBlock clean-cut builder
            </span>
            <span className="font-mono text-[11px] text-ok">
              Removes {cleanResult.removedSeconds}s ({cleanResult.removedPercent}%) across {cleanResult.matchedSegments} segment{cleanResult.matchedSegments === 1 ? "" : "s"}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SPONSOR_CATEGORIES.map((cat) => {
              const active = enabledCats.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                    active
                      ? "border-warn/40 bg-warn/15 text-warn"
                      : "border-border bg-surface/60 text-muted hover:text-fg",
                  )}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
          {cleanResult.keepRanges.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 gap-1 text-[11px]"
                onClick={() => {
                  setClipQueue(
                    cleanResult.keepRanges.map((r, idx) => ({
                      id: `clean-${idx}-${r.start}-${r.end}`,
                      start: r.start,
                      end: r.end,
                      label: `Clean part ${idx + 1} (${formatTimeStamp(r.start)}–${formatTimeStamp(r.end)})`,
                    })),
                  );
                  toast.success(`Loaded ${cleanResult.keepRanges.length} clean intervals into clip queue.`);
                }}
              >
                <Scissors className="size-3" />
                Load {cleanResult.keepRanges.length} clean sections
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* FFmpeg Social / GIF / Vertical Command Builder */}
      <div className="rounded-xl border border-border bg-elevated/30 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            <Film className="size-3.5 text-accent" />
            FFmpeg post-download recipe
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => copyWithFeedback("ffmpeg-recipe", recipe.command, "FFmpeg command copied.")}
          >
            {copiedId === "ffmpeg-recipe" ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
            Copy command
          </Button>
        </div>
        <div className="flex flex-wrap gap-1">
          {RECIPES.map((kind) => {
            const meta = buildFfmpegRecipe(kind, { inputFile: "video.mp4", start: props.startSec, end: props.endSec });
            return (
              <button
                key={kind}
                type="button"
                onClick={() => setRecipeKind(kind)}
                className={cn(
                  "rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer",
                  recipeKind === kind
                    ? "border-accent/40 bg-accent/15 text-accent font-medium"
                    : "border-border bg-surface/60 text-muted hover:text-fg",
                )}
              >
                {meta.label}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-muted">{recipe.description}</p>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {recipeKind === "social-mp4" || recipeKind === "speed-2x" || recipeKind === "prores-422" || recipeKind === "dnxhr-sq" ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="font-mono text-[10px] text-subtle">Aspect:</span>
              {ASPECT_PRESETS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAspectPreset(a.id)}
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer",
                    aspectPreset === a.id
                      ? "border-accent/50 bg-accent/15 text-accent"
                      : "border-border bg-surface/60 text-muted hover:text-fg",
                  )}
                >
                  {a.label}
                </button>
              ))}
            </div>
          ) : null}
          {(recipeKind === "vertical-short" ||
            ((recipeKind === "social-mp4" || recipeKind === "speed-2x" || recipeKind === "prores-422" || recipeKind === "dnxhr-sq") &&
              aspectPreset !== "original")) ? (
            <label className="inline-flex items-center gap-1 font-mono text-[10px] text-muted">
              Anchor
              <select
                aria-label="Crop anchor"
                value={cropAnchor}
                onChange={(e) => setCropAnchor(e.target.value as CropAnchor)}
                className="h-6 rounded border border-border bg-surface px-1.5 text-fg"
              >
                {CROP_ANCHORS.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            </label>
          ) : null}
          {recipeKind === "social-mp4" || recipeKind === "vertical-short" || recipeKind === "boomerang" || recipeKind === "speed-2x" ? (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted">
              <label className="inline-flex items-center gap-1">
                Encoder
                <select
                  aria-label="Hardware encoder"
                  value={hwEncoder}
                  onChange={(e) => setHwEncoder(e.target.value as HwEncoder)}
                  className="h-6 rounded border border-border bg-surface px-1.5 text-fg"
                >
                  {HW_ENCODERS.map((e) => (
                    <option key={e.id} value={e.id}>{e.label}</option>
                  ))}
                </select>
              </label>
              <label className="inline-flex items-center gap-1">
                CRF {crf}
                <input
                  type="range"
                  aria-label="CRF quality"
                  min={16}
                  max={28}
                  value={crf}
                  onChange={(e) => setCrf(Number(e.target.value))}
                  className="w-16 accent-[var(--accent)]"
                />
              </label>
              <label className="inline-flex items-center gap-1">
                FPS
                <select
                  aria-label="FPS cap"
                  value={fpsCap}
                  onChange={(e) => setFpsCap(Number(e.target.value))}
                  className="h-6 rounded border border-border bg-surface px-1 text-fg"
                >
                  <option value={0}>Source</option>
                  <option value={60}>60</option>
                  <option value={30}>30</option>
                  <option value={24}>24</option>
                </select>
              </label>
            </div>
          ) : null}
          {recipeKind === "social-mp4" || recipeKind === "vertical-short" || recipeKind === "speed-2x" ? (
            <>
              <label className="inline-flex items-center gap-1.5 text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={burnSubtitles}
                  onChange={(e) => setBurnSubtitles(e.target.checked)}
                  className="rounded border-border accent-[var(--accent)]"
                />
                Burn-in captions (.srt)
              </label>
              <label className="inline-flex items-center gap-1.5 text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={burnTimecode}
                  onChange={(e) => setBurnTimecode(e.target.checked)}
                  className="rounded border-border accent-[var(--accent)]"
                />
                Timecode overlay
              </label>
            </>
          ) : null}
          {recipeKind === "social-mp4" || recipeKind === "vertical-short" || recipeKind === "speed-2x" || recipeKind === "extract-audio" ? (
            <div className="flex flex-wrap items-center gap-2 text-muted">
              <label className="inline-flex items-center gap-1 font-mono text-[10px]">
                Fade
                <select
                  aria-label="Audio fade seconds"
                  value={audioFadeSec}
                  onChange={(e) => setAudioFadeSec(Number(e.target.value))}
                  className="h-6 rounded border border-border bg-surface px-1 text-fg"
                >
                  <option value={0}>Off</option>
                  <option value={0.5}>0.5s</option>
                  <option value={1}>1.0s</option>
                  <option value={2}>2.0s</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={loudnorm}
                  onChange={(e) => setLoudnorm(e.target.checked)}
                  className="rounded border-border accent-[var(--accent)]"
                />
                Loudnorm (-14 LUFS)
              </label>
            </div>
          ) : null}
          {recipeKind === "gif-preview" || recipeKind === "webp-animated" ? (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted">
              <label className="inline-flex items-center gap-1">
                FPS
                <select
                  aria-label="Animated FPS"
                  value={gifFps}
                  onChange={(e) => setGifFps(Number(e.target.value))}
                  className="h-6 rounded border border-border bg-surface px-1 text-fg"
                >
                  {[10, 12, 15, 24].map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="inline-flex items-center gap-1">
                Width
                <select
                  aria-label="Animated width"
                  value={gifWidth}
                  onChange={(e) => setGifWidth(Number(e.target.value))}
                  className="h-6 rounded border border-border bg-surface px-1 text-fg"
                >
                  {[320, 480, 540, 640].map((v) => (
                    <option key={v} value={v}>{v}px</option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </div>
        <pre className="overflow-x-auto rounded-lg border border-border/60 bg-bg/80 p-2 font-mono text-[11px] text-fg">
          {recipe.command}
        </pre>
      </div>

      {/* Shareable Timestamp, Citation & Velo Deep Link Builder */}
      <div className="rounded-xl border border-border bg-elevated/30 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            <Share2 className="size-3.5 text-accent" />
            Share, citation & Velo deep link
          </span>
          <div className="flex flex-wrap gap-1">
            {(["markdown", "timestamped", "plain", "html"] as const).map((style) => (
              <button
                key={style}
                type="button"
                onClick={() => setCitationStyle(style)}
                className={cn(
                  "rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase cursor-pointer",
                  citationStyle === style
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-border bg-surface/60 text-muted hover:text-fg",
                )}
              >
                {style}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-lg border border-border/60 bg-bg/80 p-2 font-mono text-[11px] text-fg break-all">
          {shareText}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => copyWithFeedback("citation", shareText, "Citation copied.")}
          >
            {copiedId === "citation" ? <Check className="size-3 text-ok" /> : <Copy className="size-3" />}
            Copy citation
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => {
              const clean = canonicalizeYoutubeUrl(props.video.id, {
                short: true,
                timestampSec: props.startSec > 0 ? props.startSec : null,
              });
              if (clean) copyWithFeedback("clean-url", clean, "Clean timestamped URL copied.");
            }}
          >
            Copy clean youtu.be{props.startSec > 0 ? `?t=${props.startSec}` : ""}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => {
              const origin = typeof window !== "undefined" ? window.location.origin : "https://velo.app";
              const deep = buildVeloDeepLink({
                origin,
                videoId: props.video.id,
                preset: props.selected?.id ?? null,
                timestampSec: props.startSec > 0 ? props.startSec : null,
              });
              copyWithFeedback("deep-link", deep, "Velo deep link copied.");
            }}
          >
            Copy Velo deep link
          </Button>
        </div>
      </div>
    </div>
  );
}

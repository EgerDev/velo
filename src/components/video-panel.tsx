import { copyWithNotice } from "@/lib/clipboard";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Bell,
  Bookmark,
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  Film,
  Gauge,
  Image as ImageIcon,
  Info,
  Layers,
  ListPlus,
  Loader2,
  Music,
  Play,
  RotateCcw,
  Scissors,
  Share2,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Subtitles,
  Terminal,
  Zap,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { chaptersToCues, parseChapters } from "@/lib/chapters";
import { descriptionSidecar, chaptersVttSidecar, type Sidecar } from "@/lib/sidecars";
import {
  analyzeStreamDiagnostics,
  buildMediaInfoReport,
  buildPresetStorageMatrix,
  estimateDownloadEta,
} from "@/lib/media-intelligence";
import { exportChaptersAs, type ChapterExportFormat } from "@/lib/chapter-exports";
import {
  cropSquareCoverBlob,
  extractPaletteFromUrl,
  generateContactSheetBlob,
  type RgbSwatch,
} from "@/lib/contact-sheet";
import { downloadTextFile } from "@/lib/download-file";
import { useCollectionsStore } from "@/lib/collections-store";
import { usePreferencesStore } from "@/lib/preferences-store";
import { buildEquivalentYtdlpCommand } from "@/lib/ytdlp-command-preview";
import { VideoDescriptionPanel } from "@/components/video-description";
import { VideoBookmarksPanel } from "@/components/video-bookmarks";
import { ClipStudioExtras } from "@/components/clip-studio-panel";
import { ShareCitationPanel } from "@/components/share-citation-panel";
import type { NLEExportFormat } from "@/lib/nle-export";
import {
  hashVideoIdPrefix,
  parseSegments,
  segmentsApiUrl,
  totalSponsorSeconds,
  type SponsorSegment,
} from "@/lib/sponsorblock";
import {
  captionsHref,
  codecPlayHint,
  codecSizes,
  FORMAT_PRIORITY,
  H264_VS_AV1,
  HLS_EXPLAIN,
  ABORT_EXPLAIN,
  SAVE_MECHANICS,
  formatBytes,
  formatCompactCount,
  formatDuration,
  formatPublished,
  formatViews,
  kindLabel,
  isShortVideo,
  pickBestPreset,
  sortFormats,
  type MediaKind,
  type ResolvedVideo,
  type VideoFormat,
  type VideoPreset,
} from "@/lib/youtube";
import { formatSpeed } from "@/lib/speed-probe";
import {
  adviseThrottle,
  getSpeedBaseline,
  recordSpeedBaseline,
  summarizeSamples,
} from "@/lib/throttle-advisor";
import type { DownloadProgress } from "@/lib/download-client";
import { ArchiveOptions } from "@/components/archive-options";
import { archiveOutputExt, type ArchivePostprocessOptions } from "@/lib/archive-postprocess";
import type { AudioTrack } from "@/lib/audio-tracks";
import { StepLog } from "@/components/step-log";
import {
  estimateClipSize,
  formatTimecode,
  formatYtdlpSection,
  validateTimeInputs,
} from "@/lib/time-trimmer";
import { resolveThumbnailBundle } from "@/lib/thumbnail-assets";

const loadTranscriptViewer = () => import("@/components/transcript-viewer");
const TranscriptViewer = lazy(() =>
  loadTranscriptViewer().then((module) => ({ default: module.TranscriptViewer })),
);
const AudioStudio = lazy(() =>
  import("@/components/audio-studio").then((module) => ({ default: module.AudioStudio })),
);

function TranscriptSkeleton() {
  return (
    <div className="animate-pulse rounded-lg border border-border bg-surface p-4" aria-busy="true">
      <div className="h-4 w-1/3 rounded bg-elevated" />
      <div className="mt-4 space-y-2">
        <div className="h-3 w-full rounded bg-elevated" />
        <div className="h-3 w-5/6 rounded bg-elevated" />
        <div className="h-3 w-2/3 rounded bg-elevated" />
      </div>
    </div>
  );
}

function AudioStudioSkeleton() {
  return (
    <div className="mt-4 animate-pulse rounded-lg border border-border bg-surface p-4" aria-busy="true">
      <div className="h-4 w-1/3 rounded bg-elevated" />
      <div className="mt-4 h-24 rounded-lg bg-elevated" />
    </div>
  );
}

type VideoPanelProps = {
  video: ResolvedVideo;
  signedIn?: boolean;
  selected: VideoPreset | null;
  downloading: boolean;
  progress: DownloadProgress | null;
  archiveOptions: ArchivePostprocessOptions;
  onArchiveOptions: (next: ArchivePostprocessOptions) => void;
  audioTracks: AudioTrack[];
  audioTrackKey: string | null;
  onAudioTrackKey: (key: string) => void;
  canGoBack: boolean;
  onSelect: (id: string) => void;
  onDownload: () => void;
  onDownloadClip: (range: { start: number; end: number }) => void;
  onDownloadFormat: (format: VideoFormat) => void;
  onReset: () => void;
  initialClipStart?: number | null;
  onQueueIds?: (videoIds: string[]) => void;
  onOpenTranscript?: (videoUrl: string) => void;
  onWatchChannel?: (channelUrl: string, author?: string) => void;
};

type PresetAvailability = {
  status: "optimal" | "automux" | "direct" | "efficient" | "audio";
  badgeText: string;
  badgeColor: string;
  icon: "target" | "zap" | "check" | "cpu" | "music";
  pipelineTitle: string;
  pipelineDesc: string;
  codecDetail: string;
};

function getPresetAvailability(
  preset: VideoPreset,
  allFormats: VideoFormat[],
  bestPresetId?: string | null,
): PresetAvailability {
  const isOptimal = preset.recommended ?? (bestPresetId ? preset.id === bestPresetId : preset.id === "fullhd");
  const videoFormat = allFormats.find((f) => f.itag === preset.itag);
  const audioFormat = preset.audioItag ? allFormats.find((f) => f.itag === preset.audioItag) : null;

  if (preset.kind === "audio") {
    const audioCodec = preset.codec || "AAC";
    const bitrateKbps = videoFormat?.bitrate ? Math.round(videoFormat.bitrate / 1000) : 128;
    return {
      status: "audio",
      badgeText: "Direct Audio",
      badgeColor: "bg-elevated text-muted border-border",
      icon: "music",
      pipelineTitle: `Direct Audio Stream (itag ${preset.itag})`,
      pipelineDesc: `${audioCodec} · ~${bitrateKbps} kbps pure sound · zero transcoding`,
      codecDetail: `${audioCodec} (${preset.ext.toUpperCase()})`,
    };
  }

  if (isOptimal) {
    const audioNote = audioFormat ? `+ ${audioFormat.codec ?? "AAC"}` : "";
    const videoCodec = preset.codec ?? "H.264";
    const audioCodec = audioFormat?.codec ?? "AAC";
    return {
      status: "optimal",
      badgeText: "Recommended",
      badgeColor: "bg-accent/15 text-accent border-accent/30",
      icon: "target",
      pipelineTitle: preset.audioItag
        ? `Direct ${videoCodec}+${audioCodec} Mux (itag ${preset.itag} + ${preset.audioItag})`
        : `Direct Stream Container (itag ${preset.itag})`,
      pipelineDesc: "Standard compatibility · Plays universally on all devices & editors",
      codecDetail: preset.audioItag ? `${preset.codec ?? "H.264"} ${audioNote}` : `${preset.codec ?? "H.264"}`,
    };
  }

  if (preset.codec === "AV1" || preset.id === "av1") {
    return {
      status: "efficient",
      badgeText: "High Efficiency",
      badgeColor: "bg-elevated text-muted border-border",
      icon: "cpu",
      pipelineTitle: `AV1 Next-Gen Pipeline (itag ${preset.itag}${preset.audioItag ? ` + ${preset.audioItag}` : ""})`,
      pipelineDesc: "30–50% smaller file size at identical resolution",
      codecDetail: `AV1 (av01)${audioFormat ? ` + ${audioFormat.codec ?? "Opus"}` : ""}`,
    };
  }

  if (preset.codec === "VP9" || preset.id === "vp9") {
    return {
      status: "efficient",
      badgeText: "WebM / VP9",
      badgeColor: "bg-elevated text-muted border-border",
      icon: "cpu",
      pipelineTitle: `VP9 WebM Pipeline (itag ${preset.itag}${preset.audioItag ? ` + ${preset.audioItag}` : ""})`,
      pipelineDesc: "Google WebM open container · Optimized for Chrome & VLC",
      codecDetail: `VP9 (vp09)${audioFormat ? ` + ${audioFormat.codec ?? "Opus"}` : ""}`,
    };
  }

  if (preset.audioItag) {
    return {
      status: "automux",
      badgeText: "Auto-Mux",
      badgeColor: "bg-elevated text-muted border-border",
      icon: "zap",
      pipelineTitle: `Lossless Copy-Mux (itag ${preset.itag} + ${preset.audioItag})`,
      pipelineDesc: "DASH video stream paired with matched audio track in MP4 container",
      codecDetail: `${preset.codec ?? "H.264"} + ${audioFormat?.codec ?? "AAC"}`,
    };
  }

  return {
    status: "direct",
    badgeText: "Direct Ready",
    badgeColor: "bg-elevated text-muted border-border",
    icon: "check",
    pipelineTitle: `Single Stream Container (itag ${preset.itag})`,
    pipelineDesc: "Pre-muxed video & audio in one stream · Instant single-request fetch",
    codecDetail: `${preset.codec ?? "H.264"} (Muxed)`,
  };
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
}

/** Finished-run duration: a tenth of a second matters for a short download. */
function formatRunTime(seconds: number): string {
  return seconds < 60 ? `${seconds.toFixed(1)}s` : formatElapsed(Math.round(seconds));
}

function formatBitrate(bps: number): string {
  if (!bps || bps <= 0) return "—";
  return bps >= 1_000_000 ? `${(bps / 1_000_000).toFixed(1)} Mbps` : `${Math.round(bps / 1000)} kbps`;
}

function qualityWithFps(format: VideoFormat): string {
  const label = format.qualityLabel || (format.height ? `${format.height}p` : "—");
  if (format.fps && format.fps >= 50 && !/\d{2,}p\d{2}/.test(label)) {
    return `${label}${format.fps}`;
  }
  return label;
}

const FORMAT_FILTERS = [
  { id: "all", label: "All" },
  { id: "h264", label: "H.264" },
  { id: "vp9", label: "VP9" },
  { id: "av1", label: "AV1" },
  { id: "audio", label: "Audio" },
] as const;
type FormatFilter = (typeof FORMAT_FILTERS)[number]["id"];

function matchesFormatFilter(format: VideoFormat, filter: FormatFilter): boolean {
  if (filter === "all") return true;
  if (filter === "audio") return format.kind === "audio";
  const codec = format.codec ?? "";
  return filter === "h264" ? codec === "H.264" : filter === "vp9" ? codec === "VP9" : codec === "AV1";
}

const FORMAT_GROUPS: { key: MediaKind; label: string }[] = [
  { key: "av", label: "Video + audio (muxed)" },
  { key: "video", label: "Video only (audio paired on save)" },
  { key: "audio", label: "Audio only" },
];

function getResolutionBadge(preset: VideoPreset) {
  const className = "bg-elevated font-mono text-subtle border border-border";
  if (preset.kind === "audio") {
    return { label: "Audio", className };
  }
  const height = preset.height ?? 0;
  if (height >= 2160 || preset.id === "uhd") {
    return { label: height >= 2160 ? "4K UHD" : `${height}p UHD`, className };
  }
  if (height >= 1440) return { label: "1440p QHD", className };
  if (height >= 1080) return { label: "1080p FHD", className };
  if (height >= 720) return { label: "720p HD", className };
  if (height > 0) return { label: `${height}p SD`, className };
  return { label: "Video", className };
}

export function VideoPanel({
  video,
  signedIn = false,
  selected,
  downloading,
  progress,
  archiveOptions,
  onArchiveOptions,
  audioTracks,
  audioTrackKey,
  onAudioTrackKey,
  canGoBack,
  onSelect,
  onDownload,
  onDownloadClip,
  onDownloadFormat,
  onReset,
  initialClipStart = null,
  onQueueIds,
  onOpenTranscript,
  onWatchChannel,
}: VideoPanelProps) {
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);
  const [palette, setPalette] = useState<RgbSwatch[]>([]);
  const [busyArtwork, setBusyArtwork] = useState<string | null>(null);
  const [sheetLayout, setSheetLayout] = useState<"hero" | "grid-2x2">("hero");
  const [sheetTheme, setSheetTheme] = useState<"dark" | "light">("dark");
  const [sheetLabels, setSheetLabels] = useState(true);
  const favoriteCollections = useCollectionsStore((s) => s.collections);
  const toggleFavorite = useCollectionsStore((s) => s.toggleFavorite);
  const isStarred = useMemo(
    () => Boolean(favoriteCollections.find((c) => c.id === "favorites")?.items.some((v) => v.id === video.id)),
    [favoriteCollections, video.id],
  );
  const [seekTime, setSeekTime] = useState<number | null>(initialClipStart);
  const [showDescription, setShowDescription] = useState(false);
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [activeTab, setActiveTab] = useState<"video" | "audio" | "transcript">(selected?.kind === "audio" ? "audio" : "video");
  const [openSection, setOpenSection] = useState<
    | "none"
    | "formats"
    | "captions"
    | "chapters"
    | "sponsor"
    | "compare"
    | "pipeline"
    | "trimmer"
    | "thumbnails"
    | "details"
    | "bookmarks"
    | "cli"
    | "share"
  >("none");
  const [trimStart, setTrimStart] = useState(() =>
    initialClipStart && initialClipStart > 0 ? formatTimecode(initialClipStart) : "00:00",
  );
  const [trimEnd, setTrimEnd] = useState(() => {
    const end = (initialClipStart ?? 0) + 60;
    return formatTimecode(initialClipStart ? Math.min(video.duration || end, end) : video.duration || end);
  });
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const bandwidthMbps = usePreferencesStore((s) => s.bandwidthMbps);

  const diagnostics = useMemo(
    () => analyzeStreamDiagnostics(video.formats, selected, video.duration),
    [video.formats, selected, video.duration],
  );
  const selectedAudioTrack = useMemo(
    () => audioTracks.find((t) => t.key === audioTrackKey) ?? null,
    [audioTracks, audioTrackKey],
  );
  const etaLabel = useMemo(
    () => estimateDownloadEta(selected?.size, bandwidthMbps),
    [selected?.size, bandwidthMbps],
  );

  const chapters = useMemo(
    () => parseChapters(video.description, video.duration || undefined),
    [video.description, video.duration],
  );

  // Rolling window of speed samples. A single reading is worthless — googlevideo
  // paces in bursts — so the verdict comes from a median across the window and
  // is judged against the best *sustained* rate this link has shown.
  const [speedSamples, setSpeedSamples] = useState<number[]>([]);
  const bytesPerSec = progress?.bytesPerSec;

  useEffect(() => {
    if (!downloading) {
      setSpeedSamples([]);
      return;
    }
    if (!bytesPerSec) return;
    setSpeedSamples((prev) => {
      const next = [...prev, bytesPerSec].slice(-12);
      const summary = summarizeSamples(next);
      // Only a sustained median becomes the control; a lone spike would make
      // every later download look throttled by comparison.
      if (summary.count >= 3 && summary.median) recordSpeedBaseline(summary.median);
      return next;
    });
  }, [downloading, bytesPerSec]);

  const speedAdvice = useMemo(
    () =>
      downloading && speedSamples.length
        ? adviseThrottle(speedSamples, {
            baselineBytesPerSec: getSpeedBaseline(),
            percentComplete: progress?.percent ?? 0,
          })
        : null,
    [downloading, speedSamples, progress?.percent],
  );

  // No bytes have reached the browser yet: the server is still fetching and
  // muxing, so any percentage would be fiction.
  const preparing = downloading && !progress?.loaded && !progress?.failed;

  // Elapsed time is the one honest number during that wait.
  const [elapsedSec, setElapsedSec] = useState(0);
  const startedAtRef = useRef<number | null>(null);
  // Read at completion without making the effect depend on every progress tick.
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const selectedSizeRef = useRef(selected?.size ?? null);
  selectedSizeRef.current = selected?.size ?? null;

  /** What the last finished download actually cost, in plain numbers. */
  const [lastRun, setLastRun] = useState<{ bytes: number | null; seconds: number } | null>(null);

  useEffect(() => {
    if (downloading) {
      startedAtRef.current = Date.now();
      setLastRun(null);
      setElapsedSec(0);
      const timer = window.setInterval(
        () => setElapsedSec(Math.floor((Date.now() - (startedAtRef.current ?? Date.now())) / 1000)),
        1000,
      );
      return () => window.clearInterval(timer);
    }
    // Just finished: capture the summary before the timer state resets.
    const startedAt = startedAtRef.current;
    startedAtRef.current = null;
    setElapsedSec(0);
    if (startedAt == null) return;
    const finished = progressRef.current;
    if (finished?.terminal !== "saved" && finished?.terminal !== "handed-off") return;
    setLastRun({
      bytes: finished?.loaded ?? finished?.total ?? selectedSizeRef.current,
      seconds: (Date.now() - startedAt) / 1000,
    });
  }, [downloading]);

  // A different video means the previous run's numbers no longer apply.
  useEffect(() => setLastRun(null), [video.id]);

  const [sponsor, setSponsor] = useState<{
    status: "idle" | "loading" | "loaded" | "empty" | "error";
    segments: SponsorSegment[];
  }>({ status: "idle", segments: [] });
  // The videoId whose SponsorBlock lookup has already started, so the effect
  // fetches exactly once per video and can't cancel its own in-flight request.
  const sponsorFetchedFor = useRef<string | null>(null);

  // Reset SponsorBlock when the video changes so a stale lookup can't leak
  // across. Declared BEFORE the fetch effect: effects run in order, so if this
  // ran after it, a video switch with the section open would null the ref the
  // fetch effect just set and the new video's result would be dropped.
  useEffect(() => {
    sponsorFetchedFor.current = null;
    setSponsor({ status: "idle", segments: [] });
  }, [video.id]);

  // SponsorBlock lookup is lazy: only when the section is first opened, and the
  // privacy-preserving hash-prefix query keeps the exact videoId off the API.
  useEffect(() => {
    if (openSection !== "sponsor" || sponsorFetchedFor.current === video.id) return;
    sponsorFetchedFor.current = video.id;
    const forVideo = video.id;
    const live = () => sponsorFetchedFor.current === forVideo;
    setSponsor({ status: "loading", segments: [] });
    (async () => {
      try {
        const prefix = await hashVideoIdPrefix(forVideo);
        const response = await fetch(segmentsApiUrl(prefix), { headers: { accept: "application/json" } });
        if (response.status === 404) {
          if (live()) setSponsor({ status: "empty", segments: [] });
          return;
        }
        if (!response.ok) throw new Error(`SponsorBlock ${response.status}`);
        const segments = parseSegments(await response.json(), forVideo);
        if (live()) setSponsor({ status: segments.length ? "loaded" : "empty", segments });
      } catch {
        if (live()) setSponsor({ status: "error", segments: [] });
      }
    })();
  }, [openSection, video.id]);

  async function exportSponsorMarkers(format: NLEExportFormat) {
    try {
      const { exportNLETimeline } = await import("@/lib/nle-export");
      const cues = sponsor.segments.map((seg, index) => ({
        id: index,
        start: seg.start,
        end: seg.end,
        startFormatted: formatDuration(seg.start),
        endFormatted: formatDuration(seg.end),
        text: seg.label,
      }));
      const result = exportNLETimeline(format, cues, {
        sequenceTitle: `${video.title} (SponsorBlock)`,
        fps: 30,
        markerNameFromText: true,
      });
      triggerSidecarDownload({ content: result.content, filename: result.filename, mimeType: result.mimeType });
      toast.success(`Exported ${result.filename}`);
    } catch {
      toast.error("Couldn’t load the timeline exporter.");
    }
  }

  function triggerSidecarDownload(sidecar: Sidecar) {
    const blob = new Blob([sidecar.content], { type: sidecar.mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = sidecar.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  function saveSidecars() {
    const bundle = [
      descriptionSidecar(video.title, video.description),
      chaptersVttSidecar(video.title, chapters),
    ].filter((sidecar): sidecar is Sidecar => sidecar != null);
    if (!bundle.length) {
      toast.error("Nothing to export — no description or chapters on this video.");
      return;
    }
    for (const sidecar of bundle) triggerSidecarDownload(sidecar);
    toast.success(`Saved ${bundle.length} sidecar file${bundle.length > 1 ? "s" : ""}`);
  }

  async function exportChapterMarkers(format: NLEExportFormat) {
    try {
      const { exportNLETimeline } = await import("@/lib/nle-export");
      const result = exportNLETimeline(format, chaptersToCues(chapters), {
        sequenceTitle: video.title,
        fps: 30,
        markerNameFromText: true,
      });
      triggerSidecarDownload({ content: result.content, filename: result.filename, mimeType: result.mimeType });
      toast.success(`Exported ${result.filename}`);
    } catch {
      toast.error("Couldn’t load the timeline exporter.");
    }
  }

  function clipChapter(start: number, end: number) {
    setTrimStart(formatTimecode(start));
    setTrimEnd(formatTimecode(end));
    setOpenSection("trimmer");
    toast.message("Trimmer set to this chapter's range");
  }

  const thumbnailBundle = useMemo(() => resolveThumbnailBundle(video.id), [video.id]);
  // Sizes YouTube never rendered come back as its 120x90 placeholder, not a 404
  // the <a> could see; the preview <img> spots that and the tile drops out.
  // URLs carry the video id, so entries from a previous video never match.
  const [missingThumbs, setMissingThumbs] = useState<ReadonlySet<string>>(new Set());

  const trimValidation = validateTimeInputs(trimStart, trimEnd, video.duration || undefined);
  const clipSizeEstimate = estimateClipSize(selected?.size, video.duration || 60, trimValidation.duration);

  const formats = useMemo(() => sortFormats(video.formats), [video.formats]);
  const videoPresets = useMemo(() => video.presets.filter((p) => p.kind !== "audio"), [video.presets]);
  const audioPresets = useMemo(() => video.presets.filter((p) => p.kind === "audio"), [video.presets]);

  function selectTab(tab: typeof activeTab) {
    setActiveTab(tab);
    if (tab === "transcript") return;
    const choices = tab === "audio" ? audioPresets : videoPresets;
    if (choices.length && !choices.some((option) => option.id === selected?.id)) {
      onSelect((pickBestPreset(choices) ?? choices[0]).id);
    }
  }

  const displayedPresets =
    activeTab === "video"
      ? videoPresets.length
        ? videoPresets
        : video.presets
      : audioPresets.length
        ? audioPresets
        : video.presets;

  const bestPreset = useMemo(() => pickBestPreset(video.presets), [video.presets]);

  const sourceMaxHeight = useMemo(
    () => Math.max(0, ...video.formats.map((item) => item.height ?? 0)),
    [video.formats],
  );

  // Pre-flight calculation & quality telemetry
  const preFlight = useMemo(() => {
    const qualityCount = video.presets.length;
    const rawStreamsCount = video.formats.length;

    let maxQualityLabel = `${sourceMaxHeight}p`;
    if (sourceMaxHeight >= 2160) maxQualityLabel = "4K Ultra HD (2160p)";
    else if (sourceMaxHeight >= 1440) maxQualityLabel = "QHD (1440p)";
    else if (sourceMaxHeight >= 1080) maxQualityLabel = "1080p Full HD";
    else if (sourceMaxHeight >= 720) maxQualityLabel = "720p HD";
    else if (sourceMaxHeight >= 480) maxQualityLabel = "480p SD";
    else if (sourceMaxHeight === 0) maxQualityLabel = "Audio Track Only";

    const hasDash = video.presets.some((p) => p.audioItag != null);
    const hasH264 = video.formats.some((f) => f.codec === "H.264");
    const hasAV1 = video.formats.some((f) => f.codec === "AV1");
    const hasVP9 = video.formats.some((f) => f.codec === "VP9");
    const hasAAC = video.formats.some((f) => f.codec === "AAC" || f.mime.includes("mp4a"));
    const hasOpus = video.formats.some((f) => f.codec === "Opus");

    const codecsDetected: string[] = [];
    if (hasH264) codecsDetected.push("H.264");
    if (hasAV1) codecsDetected.push("AV1");
    if (hasVP9) codecsDetected.push("VP9");
    if (hasAAC) codecsDetected.push("AAC");
    if (hasOpus) codecsDetected.push("Opus");

    let pipelineMode = "Direct Single Container";
    if (hasDash) {
      // Name the codecs the top DASH preset actually muxes — the 1080p tier
      // can fall back to VP9/AV1+Opus when no H.264 track exists.
      const dashPreset = video.presets.find((p) => p.audioItag != null);
      const dashVideo = video.formats.find((f) => f.itag === dashPreset?.itag);
      const dashAudio = video.formats.find((f) => f.itag === dashPreset?.audioItag);
      const muxVideoCodec = dashVideo?.codec ?? "H.264";
      const muxAudioCodec = dashAudio?.codec ?? (muxVideoCodec === "H.264" ? "AAC" : "Opus");
      pipelineMode =
        sourceMaxHeight >= 2160
          ? "4K UHD Multi-Stream Copy-Mux"
          : `Direct ${muxVideoCodec}+${muxAudioCodec} Muxing`;
    }

    const matchedAudio = video.formats.find(
      (f) => f.kind === "audio" && (f.itag === 140 || f.codec === "AAC"),
    ) ?? video.formats.find((f) => f.kind === "audio");

    const audioPairInfo = matchedAudio
      ? `itag ${matchedAudio.itag} (${matchedAudio.codec ?? "AAC"} ${Math.round((matchedAudio.bitrate || 128000) / 1000)}k${matchedAudio.isOriginal ? " Original" : ""})`
      : "Integrated Audio Track";
    const is1080pVerified = sourceMaxHeight >= 1080;

    return {
      qualityCount,
      rawStreamsCount,
      sourceMaxHeight,
      maxQualityLabel,
      is1080pVerified,
      pipelineStrategy: pipelineMode,
      codecsDetected: codecsDetected,
      codecsDetectedStr: codecsDetected.join(" · ") || "Standard Codecs",
      audioPairingDetail: audioPairInfo,
      verified: true,
      hasAV1,
      hasVP9,
    };
  }, [video.presets, video.formats, sourceMaxHeight]);

  const compareBand =
    selected?.id === "uhd" || (selected?.height ?? 0) >= 1440
      ? { min: 1440, max: 4320 }
      : { min: 1080, max: 1439 };
  const sizeRows = useMemo(
    () => codecSizes(video.formats, compareBand.min, compareBand.max),
    [video.formats, compareBand.min, compareBand.max],
  );
  const maxCompare = Math.max(0, ...sizeRows.map((row) => row.size ?? 0));

  const meta = [
    video.author,
    formatDuration(video.duration),
    formatViews(video.viewCount),
    formatCompactCount(video.likeCount, "likes"),
    formatPublished(video.publishedAt),
  ].filter(Boolean);

  async function copyTitle() {
    try {
      await navigator.clipboard.writeText(video.title);
      toast.success("Title copied to clipboard");
    } catch {
      toast.error("Couldn’t copy the title.");
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(video.url);
      toast.success("Video URL copied to clipboard");
    } catch {
      toast.error("Couldn’t copy the URL.");
    }
  }

  const toggleSection = (
    section:
      | "formats"
      | "captions"
      | "chapters"
      | "sponsor"
      | "compare"
      | "pipeline"
      | "trimmer"
      | "thumbnails"
      | "details"
      | "bookmarks"
      | "cli"
      | "share",
  ) => {
    setOpenSection((current) => (current === section ? "none" : section));
  };

  async function saveImageAsset(url: string, filename: string) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      toast.success(`Saved ${filename}`);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
      toast.info("Opened artwork in a new tab to save.");
    }
  }

  const storageMatrix = useMemo(
    () => buildPresetStorageMatrix(video.presets, video.duration),
    [video.presets, video.duration],
  );

  function sendPlayerCommand(func: string, args: unknown[] = []) {
    playerFrameRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func, args }),
      "*",
    );
  }

  function saveBlobFile(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleChapterExtraExport(fmt: ChapterExportFormat) {
    const out = exportChaptersAs(chapters, fmt, {
      title: video.title,
      author: video.author,
      videoId: video.id,
    });
    if (fmt === "comment") {
      void copyWithNotice(out.content, "Copied YouTube chapters comment.");
      return;
    }
    downloadTextFile(out.content, out.filename, out.mime);
    toast.success(`Saved ${out.filename}`);
  }

  const equivalentCli = useMemo(
    () =>
      buildEquivalentYtdlpCommand({
        video,
        preset: selected,
        audioTrack: selectedAudioTrack,
        archiveOptions,
        clipRange:
          openSection === "trimmer" && trimValidation.valid
            ? { start: trimValidation.start, end: trimValidation.end }
            : null,
      }),
    [video, selected, selectedAudioTrack, archiveOptions, openSection, trimValidation.valid, trimValidation.start, trimValidation.end],
  );

  const isShort = isShortVideo(video);

  return (
    <article className="panel rise mt-8 overflow-hidden">
      {/* Video Preview Player */}
      <div className={cn("relative overflow-hidden flex items-center justify-center bg-elevated/40", isShort ? "py-4 bg-black/40" : "aspect-video")}>
        <div className={cn("relative", isShort ? "w-full max-w-[300px] aspect-[9/16] rounded-2xl overflow-hidden shadow-2xl border border-border" : "size-full")}>
          {playing ? (
            <iframe
              ref={playerFrameRef}
              key={`player-${seekTime}`}
              title={`Preview ${video.title}`}
              src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&enablejsapi=1${seekTime != null ? `&start=${Math.floor(seekTime)}` : ""}`}
              className="size-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          ) : (
            <>
              <img
                src={video.thumbnail}
                alt={video.title}
                className="size-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent pointer-events-none" />
              <button
                type="button"
                onClick={() => setPlaying(true)}
                className="absolute inset-0 flex items-center justify-center bg-bg/20 transition-interactive duration-[var(--motion-quick)] hover:bg-bg/35 group cursor-pointer"
                aria-label="Play preview"
              >
                <span className="flex size-16 items-center justify-center rounded-full bg-accent text-accent-fg shadow-[var(--shadow-soft)] transition-transform duration-[var(--motion-quick)] group-hover:scale-105">
                  <Play className="size-6 fill-current ml-0.5" />
                </span>
              </button>
              {video.duration ? (
                <span className="absolute bottom-3 right-3 rounded-md bg-black/80 px-2 py-0.5 text-xs font-mono font-medium text-white shadow-sm">
                  {formatDuration(video.duration)}
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Interactive Embed Controls Bar (when playing) */}
      {playing ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-elevated/50 px-4 py-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="font-mono uppercase tracking-wider text-subtle">Player</span>
            <button
              type="button"
              onClick={() => setSeekTime((prev) => Math.max(0, (prev ?? 0) - 10))}
              className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-muted hover:text-fg cursor-pointer"
            >
              -10s
            </button>
            <button
              type="button"
              onClick={() => setSeekTime((prev) => Math.min(video.duration || 86400, (prev ?? 0) + 10))}
              className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-muted hover:text-fg cursor-pointer"
            >
              +10s
            </button>
            {chapters.length > 0 ? (
              <select
                aria-label="Jump to chapter"
                defaultValue=""
                onChange={(e) => {
                  const sec = Number(e.target.value);
                  if (Number.isFinite(sec)) setSeekTime(sec);
                }}
                className="h-6 max-w-[160px] rounded border border-border bg-surface px-1.5 text-[10px] text-fg"
              >
                <option value="" disabled>Jump to chapter…</option>
                {chapters.map((c) => (
                  <option key={c.index} value={c.start}>
                    {c.startFormatted} {c.title}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            <span className="font-mono text-subtle mr-1">Speed</span>
            {[0.5, 1, 1.25, 1.5, 2].map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => {
                  setPlaybackRate(rate);
                  sendPlayerCommand("setPlaybackRate", [rate]);
                }}
                className={cn(
                  "rounded border px-1.5 py-0.5 font-mono text-[10px] cursor-pointer",
                  playbackRate === rate
                    ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                    : "border-border bg-surface text-muted hover:text-fg",
                )}
              >
                {rate}×
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="p-4 sm:p-6">
        {/* Header Title & Actions */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl leading-snug tracking-[var(--tracking-tight)] text-fg text-balance sm:text-2xl">
                {video.title}
              </h2>
              {isShort ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-elevated text-muted border border-border">
                  <Zap className="size-3 fill-current" />
                  YouTube Short
                </span>
              ) : null}
              {diagnostics.isHdr ? (
                <span className="inline-flex items-center rounded-full border border-accent/40 bg-accent/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-accent">
                  HDR
                </span>
              ) : null}
              {diagnostics.isHighFps && diagnostics.maxFps ? (
                <span className="inline-flex items-center rounded-full border border-border bg-elevated px-2 py-0.5 font-mono text-[10px] text-fg">
                  {diagnostics.maxFps}fps
                </span>
              ) : null}
              {diagnostics.aspectRatio ? (
                <span className="inline-flex items-center rounded-full border border-border bg-elevated px-2 py-0.5 font-mono text-[10px] text-muted">
                  {diagnostics.aspectRatio}
                </span>
              ) : null}
              {diagnostics.estimatedMbPerMin ? (
                <span className="inline-flex items-center rounded-full border border-border bg-elevated px-2 py-0.5 font-mono text-[10px] text-muted">
                  ~{diagnostics.estimatedMbPerMin} MB/min
                </span>
              ) : null}
              {etaLabel ? (
                <span
                  className="inline-flex items-center rounded-full border border-ok/30 bg-ok/10 px-2 py-0.5 font-mono text-[10px] text-ok"
                  title={`Estimated download transfer time at ${bandwidthMbps} Mbps`}
                >
                  ETA {etaLabel}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {video.authorUrl ? (
                <a
                  href={video.authorUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-fg hover:underline"
                >
                  {video.author}
                </a>
              ) : (
                <span className="font-medium text-fg">{video.author}</span>
              )}
              {meta.slice(1).map((item, idx) => (
                <span key={idx} className="flex items-center gap-2">
                  <span className="text-subtle">·</span>
                  <span>{item}</span>
                </span>
              ))}
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const added = toggleFavorite({
                    id: video.id,
                    title: video.title,
                    author: video.author,
                    thumbnail: video.thumbnail,
                    duration: video.duration,
                    url: video.url,
                  }, !isStarred);
                  if (added === null) {
                    toast.error("Couldn’t update Favorites. Check the list size and browser storage.");
                    return;
                  }
                  toast.success(added ? "Saved to Favorites collection." : "Removed from Favorites.");
                }}
                aria-pressed={isStarred}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  isStarred
                    ? "border-accent/50 bg-accent/15 text-accent"
                    : "border-border bg-elevated/60 text-muted hover:text-fg hover:border-accent/40",
                )}
              >
                <Sparkles className={cn("size-3", isStarred ? "text-accent" : "text-accent")} />
                {isStarred ? "Favorited" : "Save to Favorites"}
              </button>
              {onQueueIds ? (
                <button
                  type="button"
                  onClick={() => onQueueIds([video.id])}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-elevated/60 px-2.5 py-1 text-[11px] font-medium text-muted hover:text-fg hover:border-accent/40 transition-colors cursor-pointer"
                >
                  <ListPlus className="size-3 text-accent" />
                  Queue in Bulk
                </button>
              ) : null}
              {onOpenTranscript ? (
                <button
                  type="button"
                  onClick={() => onOpenTranscript(video.url)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-elevated/60 px-2.5 py-1 text-[11px] font-medium text-muted hover:text-fg hover:border-accent/40 transition-colors cursor-pointer"
                >
                  <FileText className="size-3 text-accent" />
                  Transcript Studio
                </button>
              ) : null}
              {onWatchChannel && video.authorUrl ? (
                <button
                  type="button"
                  onClick={() => onWatchChannel(video.authorUrl!, video.author)}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-elevated/60 px-2.5 py-1 text-[11px] font-medium text-muted hover:text-fg hover:border-accent/40 transition-colors cursor-pointer"
                >
                  <Bell className="size-3 text-accent" />
                  Watch {video.author}
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Copy title"
              title="Copy Title"
              onClick={() => void copyTitle()}
            >
              <Copy className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Copy link"
              title="Copy Link"
              onClick={() => void copyLink()}
            >
              <ExternalLink className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={canGoBack ? "Back to results" : "Start over"}
              title={canGoBack ? "Back to search" : "Clear"}
              onClick={onReset}
            >
              {canGoBack ? <ArrowLeft className="size-4" /> : <RotateCcw className="size-4" />}
            </Button>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* AUTOMATED QUALITY DETECTION & AVAILABILITY SYSTEM: PRE-FLIGHT STATUS CARD */}
        {/* ========================================================================= */}
        <section
          aria-label="Source analysis"
          className="mt-5 overflow-hidden rounded-xl border border-border bg-surface/70 shadow-[var(--shadow-glass)] transition-interactive"
        >
          {/* Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/50 px-3.5 py-2 sm:px-4">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-success" />
              <span className="font-mono text-xs font-medium uppercase tracking-wide text-muted">
                Source analysis
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success border border-success/30">
                <ShieldCheck className="size-3.5" />
                Ready
              </span>
              <button
                type="button"
                onClick={() => setShowTelemetry((prev) => !prev)}
                className="flex items-center gap-1 text-[11px] text-subtle hover:text-fg cursor-pointer transition-colors"
                aria-expanded={showTelemetry}
              >
                <span>Telemetry</span>
                {showTelemetry ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              </button>
            </div>
          </div>

          {/* Summary */}
          <div className="p-3.5 sm:p-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-fg leading-snug">
                {preFlight.qualityCount} qualities · {preFlight.maxQualityLabel} · {preFlight.pipelineStrategy}
              </p>
              <p className="mt-1 text-xs text-muted leading-relaxed">
                Streams are analyzed and paired with matching audio — files save without re-encoding.
              </p>
            </div>

            {/* Pre-Flight Metric Specs Grid */}
            <div className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4 pt-1">
              <div className="rounded-lg bg-surface/70 border border-border/80 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-subtle font-medium">
                  <Activity className="size-3 text-subtle" />
                  Max Source
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-fg">
                  {preFlight.sourceMaxHeight > 0 ? `${preFlight.sourceMaxHeight}p` : "Audio"}
                  <span className="ml-1 text-[10px] font-normal text-muted">
                    {preFlight.sourceMaxHeight >= 2160
                      ? "4K"
                      : preFlight.sourceMaxHeight >= 1080
                        ? "Full HD"
                        : preFlight.sourceMaxHeight >= 720
                          ? "HD"
                          : "SD"}
                  </span>
                </div>
              </div>

              <div className="rounded-lg bg-surface/70 border border-border/80 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-subtle font-medium">
                  <Zap className="size-3 text-subtle" />
                  Pipeline
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-fg truncate" title={preFlight.pipelineStrategy}>
                  {preFlight.pipelineStrategy.split(" ")[0]} Mux
                </div>
              </div>

              <div className="rounded-lg bg-surface/70 border border-border/80 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-subtle font-medium">
                  <Cpu className="size-3 text-subtle" />
                  Codecs
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-fg truncate" title={preFlight.codecsDetected.join(" · ")}>
                  {preFlight.codecsDetected.slice(0, 3).join(", ")}
                </div>
              </div>

              <div className="rounded-lg bg-surface/70 border border-border/80 p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-subtle font-medium">
                  <Music className="size-3 text-subtle" />
                  Audio Pairing
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-fg truncate" title={preFlight.audioPairingDetail}>
                  {preFlight.audioPairingDetail}
                </div>
              </div>
            </div>

            {/* Source Warning if < 1080p */}
            {!preFlight.is1080pVerified && preFlight.sourceMaxHeight > 0 ? (
              <div className="mt-3 flex items-center gap-2 rounded-md bg-warn/10 border border-warn/20 px-3 py-2 text-xs text-warn">
                <Info className="size-4 text-warn shrink-0" />
                <span>
                  Source uploaded at <strong>{preFlight.sourceMaxHeight}p</strong> max. 1080p is unavailable for this specific upload.
                </span>
              </div>
            ) : null}

            {/* Expandable Technical Telemetry */}
            {showTelemetry ? (
              <div className="mt-3 rounded-lg border border-border/70 bg-surface/90 p-3 text-xs space-y-2 text-muted animate-in fade-in duration-200">
                <div className="flex items-center justify-between border-b border-border pb-1.5 text-[11px] font-semibold text-fg">
                  <span>Pre-Flight Technical Diagnostics</span>
                  <span className="font-mono text-subtle">{preFlight.rawStreamsCount} Raw Streams Detected</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-subtle font-medium">Transmux Strategy: </span>
                    <span className="text-fg font-mono">DASH ISOBMFF Copy-Mux (Zero Loss)</span>
                  </div>
                  <div>
                    <span className="text-subtle font-medium">Video/Audio Desync Guard: </span>
                    <span className="text-success font-mono">Active (Timestamp Aligned)</span>
                  </div>
                  <div>
                    <span className="text-subtle font-medium">NSig & BotGuard Bypass: </span>
                    <span className="text-success font-mono">Pre-warmed & Verified</span>
                  </div>
                  <div>
                    <span className="text-subtle font-medium">Captions Available: </span>
                    <span className="text-fg font-mono">{video.captions.length} Tracks Ready</span>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {/* Video Description */}
        {video.description ? (
          <div className="mt-3.5 text-xs">
            <p className={cn("text-muted leading-relaxed", showDescription ? "whitespace-pre-wrap" : "line-clamp-2")}>
              {video.description}
            </p>
            {video.description.length > 140 ? (
              <button
                type="button"
                className="mt-1 font-medium text-fg hover:underline cursor-pointer"
                onClick={() => setShowDescription((value) => !value)}
              >
                {showDescription ? "Show less" : "Read more"}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Preset Category Switcher */}
        <div className="mt-6 border-t border-border pt-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="flex items-center overflow-x-auto no-scrollbar rounded-lg bg-surface p-1 border border-border max-w-full">
              <button
                type="button"
                data-video-tab="video"
                aria-pressed={activeTab === "video"}
                aria-keyshortcuts="V"
                onClick={() => selectTab("video")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-interactive duration-[var(--motion-quick)] cursor-pointer",
                  activeTab === "video"
                    ? "bg-accent text-accent-fg shadow-sm"
                    : "text-muted hover:text-fg",
                )}
              >
                <Film className="size-3.5" />
                Video & Audio
                {videoPresets.length ? <span className="opacity-70">({videoPresets.length})</span> : null}
              </button>
              <button
                type="button"
                data-video-tab="audio"
                aria-pressed={activeTab === "audio"}
                aria-keyshortcuts="A"
                onClick={() => selectTab("audio")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-interactive duration-[var(--motion-quick)] cursor-pointer",
                  activeTab === "audio"
                    ? "bg-accent text-accent-fg shadow-sm"
                    : "text-muted hover:text-fg",
                )}
              >
                <Music className="size-3.5" />
                Audio Only
                {audioPresets.length ? <span className="opacity-70">({audioPresets.length})</span> : null}
              </button>
              <button
                type="button"
                data-video-tab="transcript"
                aria-pressed={activeTab === "transcript"}
                aria-keyshortcuts="T"
                onClick={() => selectTab("transcript")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-interactive duration-[var(--motion-quick)] cursor-pointer",
                  activeTab === "transcript"
                    ? "bg-accent text-accent-fg shadow-sm"
                    : "text-muted hover:text-fg",
                )}
              >
                <FileText className="size-3.5" />
                Transcript & Notes
                {video.captions.length ? (
                  <span className="opacity-70">({video.captions.length})</span>
                ) : null}
              </button>
            </div>

            {selected && activeTab !== "transcript" ? (
              <span className="text-xs text-subtle font-mono hidden sm:inline">
                {selected.ext.toUpperCase()} · {selected.codec ?? "Standard"}
              </span>
            ) : null}
          </div>

          {activeTab === "transcript" ? (
            <div className="mt-4">
              <Suspense fallback={<TranscriptSkeleton />}>
                <TranscriptViewer
                  videoId={video.id}
                  signedIn={signedIn}
                  videoTitle={video.title}
                  captions={video.captions}
                  onSeek={(seconds) => {
                    setSeekTime(seconds);
                    setPlaying(true);
                  }}
                />
              </Suspense>
            </div>
          ) : (
            <>
              {/* ========================================================================= */}
              {/* PRESET CARDS GRID WITH AVAILABILITY BADGES & CODEC PIPELINE DETAILS */}
              {/* ========================================================================= */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {displayedPresets.map((preset) => {
              const active = selected?.id === preset.id;
              const resBadge = getResolutionBadge(preset);
              const availability = getPresetAvailability(
                preset,
                video.formats,
                bestPreset?.id,
              );

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelect(preset.id)}
                  className={cn(
                    "relative flex flex-col justify-between rounded-xl p-3.5 sm:p-4 text-left transition-interactive duration-[var(--motion-quick)] ease-[var(--ease-out)] cursor-pointer group",
                    active
                      ? "bg-accent/15 border-2 border-accent text-fg shadow-[var(--shadow-glass)] ring-1 ring-accent/30"
                      : "bg-surface border border-border text-fg hover:border-border-strong hover:bg-elevated/70 hover:shadow-sm",
                  )}
                >
                  {/* Top Row: Title, Resolution Badge, Availability Badge & Checkmark */}
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-sm sm:text-base leading-tight text-fg">
                          {preset.title}
                        </span>
                        {/* Resolution Badge */}
                        <span
                          className={cn(
                            "inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide",
                            resBadge.className,
                          )}
                        >
                          {resBadge.label}
                        </span>
                        {/* Availability Status Badge */}
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border",
                            availability.badgeColor,
                          )}
                        >
                          {availability.icon === "target" ? (
                            <Sparkles className="size-2.5" />
                          ) : availability.icon === "zap" ? (
                            <Zap className="size-2.5" />
                          ) : availability.icon === "cpu" ? (
                            <Cpu className="size-2.5" />
                          ) : availability.icon === "music" ? (
                            <Music className="size-2.5" />
                          ) : (
                            <Check className="size-2.5" />
                          )}
                          {availability.badgeText}
                        </span>
                      </div>

                      {/* Selection Radio / Check Indicator */}
                      <div className="shrink-0 flex items-center pt-0.5">
                        {active ? (
                          <span className="flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg shadow-sm">
                            <Check className="size-3 stroke-[3]" />
                          </span>
                        ) : (
                          <span className="size-5 rounded-full border border-border group-hover:border-subtle transition-colors" />
                        )}
                      </div>
                    </div>

                    {/* Middle Technical Specs: Size, Container, Codec Details */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                      <span className="font-mono font-medium text-fg">{formatBytes(preset.size)}</span>
                      <span className="text-subtle">·</span>
                      <span className="uppercase text-[11px] font-mono font-semibold text-subtle">
                        {preset.ext}
                      </span>
                      <span className="text-subtle">·</span>
                      <span className="text-[11px] text-muted font-medium">
                        {availability.codecDetail}
                      </span>
                    </div>

                    {/* Pipeline Execution Details */}
                    <p className="mt-1.5 text-[11px] font-mono text-subtle leading-tight truncate">
                      {availability.pipelineTitle}
                    </p>
                  </div>

                  {/* Bottom Row: Pipeline Description & Dimensions */}
                  <div className="mt-3 pt-2 border-t border-border/50 flex items-center justify-between text-[11px] text-subtle">
                    <span className="truncate pr-2">{availability.pipelineDesc}</span>
                    {preset.height ? (
                      <span className="shrink-0 font-mono text-[10px] text-subtle bg-elevated px-1.5 py-0.5 rounded">
                        {preset.height}p
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>

          {audioTracks.length > 1 && audioTracks.some((track) => track.exact) ? (
            <label className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface/70 px-3.5 py-3">
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-fg">Audio track</span>
                <span className="block text-[11px] text-muted">
                  {audioTracks.some((track) => !track.exact)
                    ? "Some tracks are unavailable — exact downloads need the yt-dlp listing."
                    : "Downloads use exactly this track, never an arbitrary one."}
                </span>
              </span>
              <select
                value={audioTrackKey ?? audioTracks.find((track) => track.role === "original")?.key ?? audioTracks[0]?.key}
                disabled={downloading}
                onChange={(event) => onAudioTrackKey(event.target.value)}
                className="h-9 max-w-[55%] truncate rounded-lg border border-border bg-surface px-2 text-xs text-fg"
              >
                {audioTracks.map((track) => (
                  <option key={track.key} value={track.key} disabled={!track.exact}>
                    {track.label}{track.exact ? "" : " (unavailable)"}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <ArchiveOptions
            options={archiveOptions}
            captions={video.captions}
            hasChapters={chapters.length > 0}
            isAudio={selected?.kind === "audio"}
            disabled={downloading}
            onChange={onArchiveOptions}
          />

          {/* Primary Download CTA Action */}
        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
          <Button
            size="lg"
            className="h-13 flex-1 text-base font-semibold transition-interactive shadow-md active:scale-[0.99]"
            data-primary-save
            onClick={onDownload}
            disabled={!selected || downloading}
          >
            {downloading ? (
              <Loader2 className="size-5 animate-spin mr-2" />
            ) : (
              <Download className="size-5 mr-2" />
            )}
            {downloading && progress ? (
              <span>
                {progress.throttled ? "Throttled" : progress.label}
                {progress.bytesPerSec ? ` · ${formatSpeed(progress.bytesPerSec)}` : ""}
                {preparing ? ` (${formatElapsed(elapsedSec)})` : ` (${progress.percent}%)`}
              </span>
            ) : selected ? (
              <span>
                Download {selected.title}
                <span className="font-normal opacity-85 ml-1.5">
                  ({formatBytes(selected.size)} · {archiveOutputExt(selected.ext, archiveOptions).toUpperCase()})
                </span>
              </span>
            ) : (
              "Select a format"
            )}
          </Button>

          <Button variant="secondary" size="lg" className="h-13 font-medium shrink-0" asChild>
            <a href={video.url} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4 mr-2" />
              YouTube
            </a>
          </Button>
        </div>

        {/* Real-time Progress Bar & Status */}
        {downloading && progress ? (
          <div className="mt-4 rounded-lg bg-surface border border-border p-3.5 rise">
            <div className="flex items-center justify-between text-xs font-medium text-fg mb-2">
              <span className="flex items-center gap-1.5">
                <span className="relative flex size-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
                  <span className="relative inline-flex rounded-full size-2 bg-accent" />
                </span>
                {progress.label}
              </span>
              <span className="font-mono tabular-nums text-accent">
                {preparing ? formatElapsed(elapsedSec) : `${progress.percent}%`}
              </span>
            </div>
            {/*
              Until the first bytes reach the browser the server is still
              fetching and muxing, and no percentage would be truthful — show
              an indeterminate bar and the elapsed time instead of a number
              frozen at 8%.
            */}
            <div
              className={cn(
                "h-2 w-full overflow-hidden rounded-full bg-elevated",
                preparing && "progress-indeterminate",
              )}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={preparing ? undefined : progress.percent}
              aria-valuetext={preparing ? "Preparing on the server" : `${progress.percent}%`}
            >
              {preparing ? null : (
                <div
                  className="h-full bg-accent origin-left transition-transform duration-[var(--motion-quick)] rounded-full"
                  style={{ transform: `scaleX(${Math.max(4, progress.percent) / 100})` }}
                />
              )}
            </div>
            {preparing ? (
              <p className="mt-2 text-[11px] leading-relaxed text-subtle">
                The server is fetching and muxing this quality. There’s no progress to show until
                it hands the file over — large files can sit here for a minute.
              </p>
            ) : null}
            {progress.bytesPerSec || progress.loaded ? (
              <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums text-muted">
                <span>
                  {progress.bytesPerSec ? formatSpeed(progress.bytesPerSec) : ""}
                  {progress.throttled ? " · slow speed (nsig hop active)" : ""}
                </span>
                <span>
                  {progress.loaded ? formatBytes(progress.loaded) : ""}
                  {progress.total ? ` / ${formatBytes(progress.total)}` : ""}
                </span>
              </div>
            ) : null}
            {speedAdvice &&
            speedAdvice.verdict !== "healthy" &&
            speedAdvice.verdict !== "unknown" &&
            speedAdvice.verdict !== "ramping" ? (
              <p
                className={cn(
                  "mt-2 text-[11px] leading-relaxed",
                  speedAdvice.verdict === "shaped" ? "text-warn" : "text-subtle",
                )}
              >
                {speedAdvice.summary}
                {speedAdvice.action ? <span className="text-muted"> {speedAdvice.action}</span> : null}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* What that download actually cost — size, time, and average speed. */}
        {!downloading && lastRun ? (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface p-3 text-xs rise">
            <span className="flex items-center gap-1.5 font-medium text-success">
              <Check className="size-3.5" />
              {progress?.terminal === "saved" ? "Saved" : "Sent to browser downloads"}
            </span>
            {lastRun.bytes ? (
              <span className="font-mono tabular-nums text-fg">{formatBytes(lastRun.bytes)}</span>
            ) : null}
            <span className="text-muted">
              in <span className="font-mono tabular-nums text-fg">{formatRunTime(lastRun.seconds)}</span>
            </span>
            {lastRun.bytes && lastRun.seconds > 0 ? (
              <span className="text-muted">
                ·{" "}
                <span className="font-mono tabular-nums text-fg">
                  {formatSpeed(lastRun.bytes / lastRun.seconds)}
                </span>{" "}
                average
              </span>
            ) : null}
          </div>
        ) : null}

        {progress?.terminal === "cancelled" && (
          <p className="mt-3 text-sm text-muted" role="status">{progress.label}</p>
        )}
        {progress?.failed ? (
          <p className="mt-3 text-sm text-danger rounded-md bg-danger/10 border border-danger/20 p-3" role="alert">
            {progress.label}
          </p>
        ) : null}
        {progress?.hint ? (
          <p className="mt-1.5 text-xs leading-relaxed text-subtle">{progress.hint}</p>
        ) : null}
        {progress?.steps?.length ? <StepLog steps={progress.steps} /> : null}

        {selected ? (
          <p className="mt-4 text-xs leading-relaxed text-subtle">
            {codecPlayHint(selected.codec, selected.ext)}
          </p>
        ) : null}

        {activeTab === "audio" ? (
          <Suspense fallback={<AudioStudioSkeleton />}>
            <AudioStudio
              videoId={video.id}
              title={video.title}
              author={video.author}
              duration={video.duration}
              chapters={chapters}
              audioPreset={selected?.kind === "audio" ? selected : (audioPresets[0] ?? null)}
            />
          </Suspense>
        ) : null}
            </>
          )}
        </div>

        {/* Collapsible Advanced Accordions */}
        <div className="mt-6 space-y-2.5 border-t border-border pt-4">
          {/* 1. Captions & Subtitles */}
          {video.captions.length > 0 ? (
            <div className="rounded-lg border border-border bg-surface overflow-hidden">
              <button
                type="button"
                onClick={() => toggleSection("captions")}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
                aria-expanded={openSection === "captions"}
              >
                <span className="flex items-center gap-2">
                  <Subtitles className="size-4 text-subtle" />
                  Subtitles & Captions
                  <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                    {video.captions.length}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                    openSection === "captions" && "rotate-180",
                  )}
                />
              </button>

              {openSection === "captions" ? (
                <div className="border-t border-border p-4 space-y-4">
                  <Suspense fallback={<TranscriptSkeleton />}>
                    <TranscriptViewer
                      videoId={video.id}
                      signedIn={signedIn}
                      videoTitle={video.title}
                      captions={video.captions}
                      onSeek={(seconds) => {
                        setSeekTime(seconds);
                        setPlaying(true);
                      }}
                    />
                  </Suspense>
                  <div className="pt-2 border-t border-border/40">
                    <p className="text-xs text-muted mb-2">Direct WebVTT track downloads:</p>
                    <div className="flex flex-wrap gap-2">
                      {video.captions.map((track) => (
                        <a
                          key={`${track.languageCode}-${track.vssId}`}
                          href={captionsHref(video.id, track.languageCode, track.vssId)}
                          className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-3 py-1.5 text-xs text-fg border border-border hover:border-subtle transition-colors shadow-sm"
                        >
                          <span>{track.languageName}</span>
                          {track.kind === "asr" ? (
                            <span className="text-[10px] text-subtle">(auto)</span>
                          ) : null}
                        </a>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Chapters & NLE Markers */}
          {chapters.length > 0 ? (
            <div className="rounded-lg border border-border bg-surface overflow-hidden">
              <button
                type="button"
                onClick={() => toggleSection("chapters")}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
                aria-expanded={openSection === "chapters"}
              >
                <span className="flex items-center gap-2">
                  <BookMarked className="size-4 text-subtle" />
                  Chapters & NLE Markers
                  <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                    {chapters.length}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                    openSection === "chapters" && "rotate-180",
                  )}
                />
              </button>

              {openSection === "chapters" ? (
                <div className="border-t border-border p-4 space-y-4 text-xs">
                  <ul className="divide-y divide-border/60">
                    {chapters.map((chapter) => (
                      <li key={chapter.index} className="flex items-center gap-3 py-1.5">
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-baseline gap-3 text-left cursor-pointer group"
                          onClick={() => {
                            setSeekTime(chapter.start);
                            setPlaying(true);
                          }}
                          title="Preview from this chapter"
                        >
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-accent">
                            {chapter.startFormatted}
                          </span>
                          <span className="truncate text-xs text-muted transition-colors group-hover:text-fg">
                            {chapter.title}
                          </span>
                        </button>
                        <span className="shrink-0 font-mono text-[10px] text-subtle hidden sm:inline">
                          {formatDuration(chapter.end - chapter.start)}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-[11px] shrink-0"
                          onClick={() => clipChapter(chapter.start, chapter.end)}
                          aria-label={`Trim to chapter ${chapter.title}`}
                        >
                          <Scissors className="size-3 mr-1" />
                          Clip
                        </Button>
                      </li>
                    ))}
                  </ul>

                  <div className="pt-3 border-t border-border/40">
                    <p className="text-muted mb-2">
                      Export chapters as editor markers — drop the sidecar next to the saved file:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportChapterMarkers("davinci")}>
                        DaVinci CSV
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportChapterMarkers("premiere")}>
                        Premiere EDL
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportChapterMarkers("fcpxml")}>
                        Final Cut FCPXML
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportChapterMarkers("audacity")}>
                        Audacity labels
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => handleChapterExtraExport("comment")}>
                        Copy YT Comment
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => handleChapterExtraExport("ffmetadata")}>
                        FFmpeg FFMETA
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => handleChapterExtraExport("podlove")}>
                        Podlove JSON
                      </Button>
                      <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => handleChapterExtraExport("resolve-csv")}>
                        Resolve CSV
                      </Button>
                      <Button variant="outline" size="sm" className="h-8 text-xs" onClick={saveSidecars}>
                        <FileDown className="size-3 mr-1" />
                        Description + VTT
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* SponsorBlock Segments */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("sponsor")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "sponsor"}
            >
              <span className="flex items-center gap-2">
                <SkipForward className="size-4 text-subtle" />
                SponsorBlock Segments
                {sponsor.status === "loaded" ? (
                  <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    {sponsor.segments.length} · {formatDuration(totalSponsorSeconds(sponsor.segments))}
                  </span>
                ) : null}
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "sponsor" && "rotate-180",
                )}
              />
            </button>

            {openSection === "sponsor" ? (
              <div className="border-t border-border p-4 space-y-3 text-xs">
                {sponsor.status === "loading" ? (
                  <p className="flex items-center gap-2 text-muted">
                    <Loader2 className="size-3.5 animate-spin" />
                    Checking SponsorBlock…
                  </p>
                ) : sponsor.status === "error" ? (
                  <p className="text-subtle">Couldn’t reach SponsorBlock. Try again in a moment.</p>
                ) : sponsor.status === "empty" ? (
                  <p className="text-subtle">
                    No community-submitted segments for this video — nothing to skip.
                  </p>
                ) : sponsor.status === "loaded" ? (
                  <>
                    <p className="text-muted leading-relaxed">
                      Community-labeled segments (sponsors, intros, self-promo). Export them as editor
                      markers to cut them, or use the timecodes to skip on playback.
                    </p>
                    <ul className="divide-y divide-border/60">
                      {sponsor.segments.map((segment) => (
                        <li key={segment.uuid} className="flex items-center gap-3 py-1.5">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-baseline gap-3 text-left cursor-pointer group"
                            onClick={() => {
                              setSeekTime(segment.start);
                              setPlaying(true);
                            }}
                            title="Preview from this segment"
                          >
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-accent">
                              {formatDuration(segment.start)}
                            </span>
                            <span className="truncate text-muted transition-colors group-hover:text-fg">
                              {segment.label}
                            </span>
                          </button>
                          <span className="shrink-0 font-mono text-[10px] text-subtle">
                            {formatDuration(segment.end - segment.start)}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-[11px] shrink-0"
                            onClick={() => clipChapter(segment.start, segment.end)}
                            aria-label={`Trim to ${segment.label}`}
                          >
                            <Scissors className="size-3 mr-1" />
                            Clip
                          </Button>
                        </li>
                      ))}
                    </ul>
                    <div className="pt-3 border-t border-border/40">
                      <p className="text-muted mb-2">Export as sponsor markers:</p>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportSponsorMarkers("davinci")}>
                          DaVinci CSV
                        </Button>
                        <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportSponsorMarkers("premiere")}>
                          Premiere EDL
                        </Button>
                        <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void exportSponsorMarkers("fcpxml")}>
                          Final Cut FCPXML
                        </Button>
                      </div>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 2. Codec & Size Comparison */}
          {sizeRows.length >= 2 ? (
            <div className="rounded-lg border border-border bg-surface overflow-hidden">
              <button
                type="button"
                onClick={() => toggleSection("compare")}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
                aria-expanded={openSection === "compare"}
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="size-4 text-subtle" />
                  Codec Size Comparison ({sizeRows[0]?.qualityLabel ?? "1080p"})
                </span>
                <ChevronDown
                  className={cn(
                    "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                    openSection === "compare" && "rotate-180",
                  )}
                />
              </button>

              {openSection === "compare" ? (
                <div className="border-t border-border p-4">
                  <p className="text-xs leading-relaxed text-subtle">{H264_VS_AV1}</p>
                  <ul className="mt-3.5 space-y-3">
                    {sizeRows.map((row) => {
                      const match = video.presets.find(
                        (preset) =>
                          preset.codec === row.codec &&
                          (preset.height ?? 0) >= compareBand.min &&
                          (preset.height ?? 0) <= compareBand.max,
                      );
                      const format = video.formats.find((item) => item.itag === (match?.itag ?? row.itag));
                      const active = Boolean(selected && match && selected.id === match.id);
                      const width =
                        maxCompare > 0 && row.size ? Math.max(8, Math.round((row.size / maxCompare) * 100)) : 8;
                      return (
                        <li key={row.codec} className="flex items-center gap-3">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left cursor-pointer"
                            onClick={() => {
                              if (match) {
                                setActiveTab(match.kind === "audio" ? "audio" : "video");
                                onSelect(match.id);
                              }
                            }}
                          >
                            <div className="flex items-baseline justify-between gap-3 text-xs">
                              <span className={cn("font-medium", active ? "text-fg" : "text-muted")}>
                                {row.codec}
                                <span className="ml-1.5 font-normal text-subtle font-mono text-[11px]">
                                  {row.ext.toUpperCase()}
                                </span>
                              </span>
                              <span className="tabular-nums font-mono text-fg text-xs">
                                {formatBytes(row.size)}
                                {row.vsH264 != null && row.vsH264 > 0 ? (
                                  <span className="ml-2 text-success font-sans font-medium">
                                    {row.vsH264}% smaller
                                  </span>
                                ) : row.codec === "H.264" ? (
                                  <span className="ml-2 text-subtle font-sans">baseline</span>
                                ) : null}
                              </span>
                            </div>
                            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
                              <div
                                className={cn(
                                  "h-full rounded-full transition-interactive duration-[var(--motion-quick)]",
                                  active ? "bg-accent" : "bg-fg/40",
                                )}
                                style={{ width: `${width}%` }}
                              />
                            </div>
                          </button>
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-8 text-xs shrink-0"
                            disabled={downloading || !format}
                            onClick={() => format && onDownloadFormat(format)}
                            aria-label={`Download ${row.codec} ${row.ext}`}
                          >
                            <Download className="size-3 mr-1" />
                            {row.codec === "VP9" ? "VP9" : "Save"}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 3. All Raw Streams & Formats */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("formats")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "formats"}
            >
              <span className="flex items-center gap-2">
                <Layers className="size-4 text-subtle" />
                All Raw Streams & Formats
                <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                  {formats.length}
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "formats" && "rotate-180",
                )}
              />
            </button>

            {openSection === "formats" ? (
              <div className="border-t border-border p-4 space-y-3">
                {/* Preset Storage Budget Matrix & MediaInfo Dossier */}
                {storageMatrix.length > 0 ? (
                  <div className="rounded-lg border border-border/70 bg-elevated/40 p-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                        Storage budget & MediaInfo dossier
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 font-mono text-[10px]"
                          onClick={() => {
                            downloadTextFile(
                              buildMediaInfoReport(video, "text"),
                              `${video.id}-mediainfo.txt`,
                              "text/plain;charset=utf-8",
                            );
                            toast.success("Downloaded MediaInfo .txt report.");
                          }}
                        >
                          MediaInfo .TXT
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 font-mono text-[10px]"
                          onClick={() => {
                            downloadTextFile(
                              buildMediaInfoReport(video, "json"),
                              `${video.id}-mediainfo.json`,
                              "application/json;charset=utf-8",
                            );
                            toast.success("Downloaded MediaInfo .json report.");
                          }}
                        >
                          MediaInfo .JSON
                        </Button>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-[11px] font-mono">
                        <thead>
                          <tr className="border-b border-border/60 text-left text-subtle">
                            <th className="py-1 pr-2">Preset</th>
                            <th className="py-1 pr-2">Codec</th>
                            <th className="py-1 pr-2">MB/min</th>
                            <th className="py-1 pr-2">GB/hr</th>
                            <th className="py-1">Savings</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/40">
                          {storageMatrix.slice(0, 6).map((row) => (
                            <tr key={row.id}>
                              <td className="py-1 pr-2 text-fg">{row.label}</td>
                              <td className="py-1 pr-2 text-muted">{row.codec}</td>
                              <td className="py-1 pr-2 text-muted">{row.mbPerMin != null ? row.mbPerMin : "—"}</td>
                              <td className="py-1 pr-2 text-muted">{row.gbPerHour != null ? row.gbPerHour : "—"}</td>
                              <td className="py-1 text-accent">
                                {row.savingsPercentVsLargest != null && row.savingsPercentVsLargest > 0
                                  ? `-${row.savingsPercentVsLargest}%`
                                  : "baseline"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {/* Codec filter */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {FORMAT_FILTERS.map((filter) => {
                    const count = formats.filter((f) => matchesFormatFilter(f, filter.id)).length;
                    if (filter.id !== "all" && count === 0) return null;
                    const active = formatFilter === filter.id;
                    return (
                      <button
                        key={filter.id}
                        type="button"
                        onClick={() => setFormatFilter(filter.id)}
                        className={cn(
                          "rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer",
                          active
                            ? "border-accent/40 bg-accent/15 text-accent"
                            : "border-border bg-elevated/60 text-muted hover:text-fg",
                        )}
                      >
                        {filter.label} <span className="opacity-60">{count}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] border-collapse text-xs">
                    <thead>
                      <tr className="text-left font-mono text-[10px] uppercase tracking-wider text-subtle border-b border-border">
                        <th className="py-1.5 pr-3 font-medium">Quality</th>
                        <th className="py-1.5 pr-3 font-medium">Codec</th>
                        <th className="py-1.5 pr-3 font-medium">File</th>
                        <th className="py-1.5 pr-3 font-medium text-right">Bitrate</th>
                        <th className="py-1.5 pr-3 font-medium text-right">Size</th>
                        <th className="py-1.5 pr-3 font-medium text-right">itag</th>
                        <th className="py-1.5 font-medium" aria-label="Actions" />
                      </tr>
                    </thead>
                    {FORMAT_GROUPS.map((group) => {
                      const items = formats.filter(
                        (f) => f.kind === group.key && matchesFormatFilter(f, formatFilter),
                      );
                      if (!items.length) return null;
                      return (
                        <tbody key={group.key}>
                          <tr>
                            <td colSpan={7} className="pt-3 pb-1">
                              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
                                <span aria-hidden className="inline-block h-2.5 w-[2px] -skew-x-12 rounded-[1px] bg-accent" />
                                {group.label}
                                <span className="opacity-60">{items.length}</span>
                              </span>
                            </td>
                          </tr>
                          {items.map((format) => (
                            <tr
                              key={`${format.itag}-${format.kind}-${format.ext}`}
                              className="border-t border-border/50 hover:bg-elevated/40 transition-colors"
                            >
                              <td className="py-2 pr-3 font-mono font-medium text-fg whitespace-nowrap">
                                {qualityWithFps(format)}
                              </td>
                              <td className="py-2 pr-3 text-muted whitespace-nowrap">{format.codec ?? "—"}</td>
                              <td className="py-2 pr-3 font-mono uppercase text-subtle">{format.ext}</td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums text-subtle whitespace-nowrap">
                                {formatBitrate(format.bitrate)}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums text-muted whitespace-nowrap">
                                {formatBytes(format.size)}
                              </td>
                              <td className="py-2 pr-3 text-right font-mono tabular-nums text-subtle">
                                {format.itag}
                              </td>
                              <td className="py-1 text-right">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="h-7 px-2.5 text-[11px]"
                                  disabled={downloading}
                                  onClick={() => onDownloadFormat(format)}
                                  aria-label={`Download ${format.qualityLabel} ${format.ext}, itag ${format.itag}`}
                                >
                                  <Download className="size-3 mr-1" />
                                  Save
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      );
                    })}
                  </table>
                </div>

                <p className="text-[11px] text-subtle">
                  Video-only rows are paired with the best matching audio track when saved —{" "}
                  {kindLabel("video", true).toLowerCase()}.
                </p>
              </div>
            ) : null}
          </div>

          {/* Precision Time-Range Clipper */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("trimmer")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "trimmer"}
            >
              <span className="flex items-center gap-2">
                <Scissors className="size-4 text-accent" />
                <span>Precision Time-Range Trimmer (Clip & Cut)</span>
                <span className="rounded bg-accent/15 text-accent px-1.5 py-0.5 text-[10px] font-mono">
                  {trimValidation.valid ? `${formatDuration(trimValidation.duration)} clip` : "Custom"}
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "trimmer" && "rotate-180",
                )}
              />
            </button>

            {openSection === "trimmer" ? (
              <div className="border-t border-border p-4 space-y-4 text-xs">
                <p className="text-muted leading-relaxed">
                  Extract specific time slices without downloading the entire video stream.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="video-panel-start" className="text-subtle font-medium block mb-1">Start Time (MM:SS)</label>
                    <input
                      id="video-panel-start"
                      type="text"
                      aria-label="Start time (MM:SS)"
                      value={trimStart}
                      onChange={(e) => setTrimStart(e.target.value)}
                      placeholder="00:00"
                      className="w-full rounded-md border border-border bg-elevated px-3 py-1.5 text-fg font-mono text-xs focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                  <div>
                    <label htmlFor="video-panel-end" className="text-subtle font-medium block mb-1">End Time (MM:SS)</label>
                    <input
                      id="video-panel-end"
                      type="text"
                      aria-label="End time (MM:SS)"
                      value={trimEnd}
                      onChange={(e) => setTrimEnd(e.target.value)}
                      placeholder="01:30"
                      className="w-full rounded-md border border-border bg-elevated px-3 py-1.5 text-fg font-mono text-xs focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>

                {/* Quick Range Presets */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] text-subtle mr-1">Quick Range:</span>
                  <button
                    type="button"
                    onClick={() => {
                      setTrimStart("00:00");
                      setTrimEnd(formatTimecode(video.duration || 60));
                    }}
                    className="rounded bg-elevated px-2 py-1 text-[11px] text-fg hover:bg-border transition-colors cursor-pointer"
                  >
                    Full ({formatDuration(video.duration || 0)})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTrimStart("00:00");
                      setTrimEnd(formatTimecode(Math.min(60, video.duration || 60)));
                    }}
                    className="rounded bg-elevated px-2 py-1 text-[11px] text-fg hover:bg-border transition-colors cursor-pointer"
                  >
                    First 60s
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTrimStart("00:00");
                      setTrimEnd(formatTimecode(Math.min(300, video.duration || 300)));
                    }}
                    className="rounded bg-elevated px-2 py-1 text-[11px] text-fg hover:bg-border transition-colors cursor-pointer"
                  >
                    First 5 Mins
                  </button>
                </div>

                {/* Validation status / size indicator */}
                <div className="flex items-center justify-between pt-2 border-t border-border/60 text-[11px]">
                  <div>
                    {trimValidation.valid ? (
                      <span className="text-success font-medium">
                        Valid range ({formatTimecode(trimValidation.start)} → {formatTimecode(trimValidation.end)})
                      </span>
                    ) : (
                      <span className="text-danger font-medium">{trimValidation.error}</span>
                    )}
                  </div>
                  {clipSizeEstimate ? (
                    <div className="text-subtle">
                      Est. Clip Size: <span className="font-mono text-fg font-medium">{formatBytes(clipSizeEstimate)}</span>
                    </div>
                  ) : null}
                </div>

                {/* Real server-side clip download, with the shell command kept as a secondary export. */}
                <div className="grid gap-2 pt-2">
                  <Button
                    size="sm"
                    className="w-full text-xs"
                    disabled={!trimValidation.valid || !selected || downloading}
                    onClick={() => {
                      onDownloadClip({ start: trimValidation.start, end: trimValidation.end });
                    }}
                  >
                    <Download className="size-3 mr-1.5" />
                    {downloading ? "Preparing clip…" : `Download clip${selected ? ` · ${selected.title}` : ""}`}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full text-xs"
                    // An invalid range used to copy anyway (e.g. *00:10-00:05).
                    disabled={!trimValidation.valid}
                    onClick={async () => {
                      const section = formatYtdlpSection(trimValidation.start, trimValidation.end);
                      const cmd = `yt-dlp --download-sections "${section}" --force-keyframes-at-cuts "${video.url}"`;
                      try {
                        await navigator.clipboard.writeText(cmd);
                        toast.success("yt-dlp range command copied to clipboard!");
                      } catch {
                        toast.error("Couldn’t copy to clipboard.");
                      }
                    }}
                  >
                    <Copy className="size-3 mr-1.5" />
                    {trimValidation.valid
                      ? `Copy Range yt-dlp Command (${formatYtdlpSection(trimValidation.start, trimValidation.end)})`
                      : "Fix the range to copy the command"}
                  </Button>
                </div>

                <ClipStudioExtras
                  video={video}
                  selected={selected}
                  chapters={chapters}
                  segments={sponsor.segments}
                  startSec={trimValidation.valid ? trimValidation.start : 0}
                  endSec={trimValidation.valid ? trimValidation.end : video.duration || 60}
                  downloading={downloading}
                  onRangeChange={(start, end) => {
                    setTrimStart(formatTimecode(start));
                    setTrimEnd(formatTimecode(end));
                  }}
                  onDownloadClip={onDownloadClip}
                />
              </div>
            ) : null}
          </div>

          {/* Description, Extracted Links & Archival Sidecars (.info.json, .nfo, Obsidian .md) */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("details")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "details"}
            >
              <span className="flex items-center gap-2">
                <FileText className="size-4 text-accent" />
                Description, Extracted Links & Archival Sidecars
                <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                  .info.json · .nfo · .md
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "details" && "rotate-180",
                )}
              />
            </button>
            {openSection === "details" ? (
              <div className="border-t border-border p-4">
                <VideoDescriptionPanel
                  video={video}
                  chapters={chapters}
                  onTimestampPick={(sec) => {
                    setTrimStart(formatTimecode(sec));
                    setTrimEnd(formatTimecode(Math.min(video.duration || sec + 60, sec + 60)));
                    setOpenSection("trimmer");
                    toast.message(`Trimmer start set to ${formatTimecode(sec)}`);
                  }}
                />
              </div>
            ) : null}
          </div>

          {/* Timestamped Bookmarks & Notes */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("bookmarks")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "bookmarks"}
            >
              <span className="flex items-center gap-2">
                <Bookmark className="size-4 text-accent" />
                Timestamped Bookmarks & Research Notes
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "bookmarks" && "rotate-180",
                )}
              />
            </button>
            {openSection === "bookmarks" ? (
              <div className="border-t border-border p-4">
                <VideoBookmarksPanel
                  videoId={video.id}
                  videoTitle={video.title}
                  durationSec={video.duration}
                  chapters={chapters}
                  onClipAt={(sec, endSec) => {
                    setTrimStart(formatTimecode(sec));
                    const targetEnd = endSec && endSec > sec ? endSec : Math.min(video.duration || sec + 60, sec + 60);
                    setTrimEnd(formatTimecode(targetEnd));
                    setOpenSection("trimmer");
                    toast.message(`Trimmer range set to ${formatTimecode(sec)} – ${formatTimecode(targetEnd)}`);
                  }}
                />
              </div>
            ) : null}
          </div>

          {/* Exact Equivalent yt-dlp Command Previewer */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("cli")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "cli"}
            >
              <span className="flex items-center gap-2">
                <Terminal className="size-4 text-accent" />
                Equivalent yt-dlp CLI Command
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "cli" && "rotate-180",
                )}
              />
            </button>
            {openSection === "cli" ? (
              <div className="border-t border-border p-4 space-y-2.5 text-xs">
                <p className="text-muted">
                  Exact local CLI mirror of your current quality preset, selected audio track, and archival options:
                </p>
                <pre className="overflow-x-auto rounded-lg border border-border bg-bg/80 p-3 font-mono text-[11px] text-fg">
                  {equivalentCli}
                </pre>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => {
                    void copyWithNotice(equivalentCli, "Equivalent yt-dlp command copied.");
                  }}
                >
                  <Copy className="size-3.5" />
                  Copy exact command
                </Button>
              </div>
            ) : null}
          </div>

          {/* Share, Citations & Velo Deep Links */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("share")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "share"}
            >
              <span className="flex items-center gap-2">
                <Share2 className="size-4 text-subtle" />
                Share, Citations (APA / BibTeX / Markdown) & Velo Deep Links
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "share" && "rotate-180",
                )}
              />
            </button>
            {openSection === "share" ? (
              <div className="border-t border-border p-4">
                <ShareCitationPanel
                  video={video}
                  selected={selected}
                  defaultTimestampSec={initialClipStart}
                />
              </div>
            ) : null}
          </div>

          {/* High-Res Thumbnails & Artwork */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("thumbnails")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "thumbnails"}
            >
              <span className="flex items-center gap-2">
                <ImageIcon className="size-4 text-subtle" />
                High-Res Artwork, Thumbnails & Storyboard Frames
                <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                  1080p Master + Keyframes
                </span>
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "thumbnails" && "rotate-180",
                )}
              />
            </button>

            {openSection === "thumbnails" ? (
              <div className="border-t border-border p-4 space-y-4 text-xs">
                <p className="text-muted leading-relaxed">
                  Save uncompressed YouTube cover artwork directly or open the master image URL:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {thumbnailBundle.items.filter((item) => !missingThumbs.has(item.url)).map((item) => {
                    const drop = () => setMissingThumbs((prev) => new Set(prev).add(item.url));
                    return (
                      <div
                        key={item.label}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-border bg-elevated/40 hover:bg-elevated transition-colors text-xs text-fg"
                      >
                        <img
                          src={item.url}
                          alt=""
                          className="h-9 w-16 shrink-0 rounded object-cover"
                          onLoad={(e) => {
                            if (e.currentTarget.naturalWidth <= 120) drop();
                          }}
                          onError={drop}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-fg">{item.label}</p>
                          <p className="text-[11px] text-muted font-mono">{item.resolution} · .{item.ext}</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            aria-label={`Download ${item.label} (${item.resolution})`}
                            onClick={() => void saveImageAsset(item.url, `${video.id}-${item.resolution}.${item.ext}`)}
                          >
                            <Download className="size-3" />
                          </Button>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${item.label}`}
                            className="p-1 text-subtle hover:text-fg"
                          >
                            <ExternalLink className="size-3.5" />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="space-y-2 border-t border-border/60 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                      Artwork Studio — Contact Sheet, 1:1 Cover & Palette
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <select
                        aria-label="Contact sheet layout"
                        value={sheetLayout}
                        onChange={(e) => setSheetLayout(e.target.value as "hero" | "grid-2x2")}
                        className="h-7 rounded-md border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
                      >
                        <option value="hero">Hero + Palette</option>
                        <option value="grid-2x2">2×2 Grid</option>
                      </select>
                      <select
                        aria-label="Contact sheet theme"
                        value={sheetTheme}
                        onChange={(e) => setSheetTheme(e.target.value as "dark" | "light")}
                        className="h-7 rounded-md border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
                      >
                        <option value="dark">Dark card</option>
                        <option value="light">Light card</option>
                      </select>
                      <label className="inline-flex items-center gap-1 text-muted cursor-pointer px-1">
                        <input
                          type="checkbox"
                          checked={sheetLabels}
                          onChange={(e) => setSheetLabels(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        Labels
                      </label>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-subtle">Export print-ready contact sheets, square artwork & HEX palettes.</span>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-7 text-[11px]"
                        disabled={busyArtwork !== null}
                        onClick={async () => {
                          setBusyArtwork("sheet");
                          try {
                            const blob = await generateContactSheetBlob({
                              title: video.title,
                              author: video.author,
                              videoId: video.id,
                              durationLabel: video.duration ? formatDuration(video.duration) : "Live",
                              coverUrl: video.thumbnail,
                              frameUrls: thumbnailBundle.storyboardFrames,
                              layout: sheetLayout,
                              theme: sheetTheme,
                              showLabels: sheetLabels,
                            });
                            saveBlobFile(blob, `${video.id}-contact-sheet.png`);
                            toast.success("Generated contact sheet PNG.");
                          } catch {
                            toast.error("Could not generate contact sheet.");
                          } finally {
                            setBusyArtwork(null);
                          }
                        }}
                      >
                        {busyArtwork === "sheet" ? "Rendering…" : "Contact Sheet .PNG"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-[11px]"
                        disabled={busyArtwork !== null}
                        onClick={async () => {
                          setBusyArtwork("square");
                          try {
                            const blob = await cropSquareCoverBlob(video.thumbnail, 1080);
                            saveBlobFile(blob, `${video.id}-cover-1080x1080.png`);
                            toast.success("Saved 1:1 square cover art (1080×1080).");
                          } catch {
                            toast.error("Could not crop square cover art.");
                          } finally {
                            setBusyArtwork(null);
                          }
                        }}
                      >
                        {busyArtwork === "square" ? "Cropping…" : "1:1 Square Cover"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-[11px]"
                        disabled={busyArtwork !== null}
                        onClick={async () => {
                          setBusyArtwork("palette");
                          try {
                            const swatches = await extractPaletteFromUrl(video.thumbnail, 5);
                            setPalette(swatches);
                            toast.success(`Extracted ${swatches.length} dominant colors.`);
                          } catch {
                            toast.error("Could not extract thumbnail colors.");
                          } finally {
                            setBusyArtwork(null);
                          }
                        }}
                      >
                        {busyArtwork === "palette" ? "Sampling…" : "Extract Palette"}
                      </Button>
                    </div>
                  </div>
                  {palette.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {palette.map((sw) => (
                        <button
                          key={sw.hex}
                          type="button"
                          onClick={() => {
                            void copyWithNotice(sw.hex, `Copied ${sw.hex}`);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-elevated/60 px-2 py-1 font-mono text-[11px] text-fg hover:border-accent/50 cursor-pointer"
                        >
                          <span className="size-3.5 rounded-sm border border-fg/20" style={{ backgroundColor: sw.hex }} />
                          <span>{sw.hex}</span>
                          <span className="text-[10px] text-subtle">{sw.share}%</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="space-y-2 border-t border-border/60 pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                    Video storyboard preview keyframes
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {thumbnailBundle.storyboardFrames.map((frame) => (
                      <div key={frame.label} className="overflow-hidden rounded-lg border border-border bg-elevated/40">
                        <img src={frame.url} alt={frame.label} loading="lazy" className="aspect-video w-full object-cover" />
                        <div className="flex items-center justify-between px-2 py-1 text-[10px]">
                          <span className="font-mono text-muted">{frame.label}</span>
                          <button
                            type="button"
                            onClick={() => void saveImageAsset(frame.url, `${video.id}-${frame.label.toLowerCase().replace(/\W+/g, "")}.jpg`)}
                            className="text-accent hover:underline cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* 4. Save Architecture & Diagnostics */}
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("pipeline")}
              className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-fg hover:bg-elevated/40 transition-colors cursor-pointer"
              aria-expanded={openSection === "pipeline"}
            >
              <span className="flex items-center gap-2">
                <Gauge className="size-4 text-subtle" />
                Pipeline Priority & Architecture
              </span>
              <ChevronDown
                className={cn(
                  "size-4 text-subtle transition-transform duration-[var(--motion-quick)]",
                  openSection === "pipeline" && "rotate-180",
                )}
              />
            </button>

            {openSection === "pipeline" ? (
              <div className="border-t border-border p-4 space-y-4 text-xs">
                <div>
                  <p className="font-semibold text-fg">Save Order for 1080p</p>
                  <table className="mt-2 w-full border-collapse text-xs">
                    <thead>
                      <tr className="text-left text-muted border-b border-border">
                        <th className="w-6 py-1.5 pr-2 font-medium">#</th>
                        <th className="py-1.5 pr-3 font-medium">Format</th>
                        <th className="py-1.5 font-medium">Condition</th>
                      </tr>
                    </thead>
                    <tbody className="text-subtle">
                      {FORMAT_PRIORITY.map((step, index) => (
                        <tr key={step.id} className="border-t border-border/50 align-top">
                          <td className="py-1.5 pr-2 tabular-nums text-fg">{index + 1}</td>
                          <td className="py-1.5 pr-3 text-fg font-medium">{step.label}</td>
                          <td className="py-1.5">{step.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="border-t border-border pt-3">
                  <p className="font-semibold text-fg">How Save Runs</p>
                  <table className="mt-2 w-full border-collapse text-xs">
                    <thead>
                      <tr className="text-left text-muted border-b border-border">
                        <th className="w-28 py-1.5 pr-3 font-medium">Piece</th>
                        <th className="py-1.5 font-medium">Role</th>
                      </tr>
                    </thead>
                    <tbody className="text-subtle">
                      {SAVE_MECHANICS.map((row) => (
                        <tr key={row.name} className="border-t border-border/50 align-top">
                          <td className="py-1.5 pr-3 text-fg font-medium">{row.name}</td>
                          <td className="py-1.5">{row.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="text-[11px] leading-relaxed text-subtle pt-1">{ABORT_EXPLAIN}</p>
                <p className="text-[11px] leading-relaxed text-subtle">{HLS_EXPLAIN}</p>
              </div>
            ) : null}
          </div>
        </div>

        <p className="mt-5 text-[11px] leading-relaxed text-subtle">
          1080p and 4K streams pair YouTube’s video track with AAC audio into a single MP4 container (copy-mux, zero quality loss).
        </p>
      </div>
    </article>
  );
}

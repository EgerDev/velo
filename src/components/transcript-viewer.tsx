import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Clock,
  Copy,
  Download,
  FileText,
  Film,
  Languages,
  Loader2,
  Play,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { VirtualRows } from "@/components/virtual-rows";
import {
  AI_PROMPT_TEMPLATES,
  cuesToJson,
  cuesToPlainText,
  cuesToSrt,
  cuesToTimestampedText,
  cuesToVtt,
  type TranscriptCue,
} from "@/lib/transcript";
import {
  exportNLETimeline,
  type NLEExportFormat,
} from "@/lib/nle-export";
import type { CaptionTrack } from "@/lib/youtube";
import { fetchTranscript } from "@/lib/resolve-video";
import { withMetadataCookies } from "@/lib/metadata-payload";

type TranscriptViewerProps = {
  videoId: string;
  signedIn?: boolean;
  videoTitle: string;
  captions: CaptionTrack[];
  onSeek?: (seconds: number) => void;
};

const EMPTY_CUES: TranscriptCue[] = [];

const NLE_FORMAT_OPTIONS: {
  id: NLEExportFormat;
  name: string;
  app: string;
  ext: string;
  desc: string;
  badge: string;
  color: string;
}[] = [
  {
    id: "davinci",
    name: "DaVinci Resolve Marker CSV",
    app: "DaVinci Resolve",
    ext: ".csv",
    desc: "SMPTE Timecode In/Out, Marker Name, Notes & Colors",
    badge: "Resolve CSV",
    color: "text-accent bg-accent/10 border-accent/20",
  },
  {
    id: "fcpxml",
    name: "Final Cut Pro XML",
    app: "Final Cut Pro",
    ext: ".fcpxml",
    desc: "FCPXML 1.9 Timeline Sequence with <marker> tags",
    badge: "FCPXML",
    color: "text-accent bg-accent/10 border-accent/20",
  },
  {
    id: "premiere",
    name: "Adobe Premiere Pro EDL",
    app: "Premiere Pro",
    ext: ".edl",
    desc: "CMX 3600 compliant marker list with clip comments",
    badge: "Premiere EDL",
    color: "text-warn bg-warn/10 border-warn/20",
  },
  {
    id: "audacity",
    name: "Audacity Label Track",
    app: "Audacity / DAW",
    ext: ".txt",
    desc: "Tab-separated high precision start, end, label",
    badge: "Audacity Labels",
    color: "text-success bg-success/10 border-success/20",
  },
];

export function TranscriptViewer({ videoId, signedIn = false, videoTitle, captions, onSeek }: TranscriptViewerProps) {
  const defaultTrack = (tracks: CaptionTrack[]) =>
    tracks.find((c) => c.kind === "manual") ?? tracks[0] ?? null;
  const [selectedTrack, setSelectedTrack] = useState<CaptionTrack | null>(() => defaultTrack(captions));

  const [trackVideoId, setTrackVideoId] = useState(videoId);
  if (videoId !== trackVideoId) {
    setTrackVideoId(videoId);
    setSelectedTrack(defaultTrack(captions));
  }

  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof fetchTranscript>> | null>(null);
  // Never expose old text under a new track label, even on the render before
  // the effect starts. Export actions all use this same guarded cue list.
  const current = result && selectedTrack && result.videoId === videoId &&
    result.languageCode === selectedTrack.languageCode && result.vssId === selectedTrack.vssId
    ? result : null;
  const cues = current?.cues ?? EMPTY_CUES;
  const totalWords = current?.totalWords ?? 0;
  const readingMinutes = current?.readingMinutes ?? 0;

  const [searchQuery, setSearchQuery] = useState("");
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [showAiPrompts, setShowAiPrompts] = useState(false);
  const [showNleMenu, setShowNleMenu] = useState(false);
  const [copiedType, setCopiedType] = useState<string | null>(null);
  const [activeCueId, setActiveCueId] = useState<number | null>(null);

  const nleMenuRef = useRef<HTMLDivElement>(null);

  // Close NLE menu when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (nleMenuRef.current && !nleMenuRef.current.contains(event.target as Node)) {
        setShowNleMenu(false);
      }
    }
    if (showNleMenu) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showNleMenu]);

  // Fetch transcript when video or track changes
  useEffect(() => {
    const controller = new AbortController();
    if (!videoId || !selectedTrack) return;
    const { languageCode, vssId } = selectedTrack;

    async function load() {
      setLoading(true);
      setResult(null);
      setShowNleMenu(false);
      setShowAiPrompts(false);
      setCopiedType(null);
      setActiveCueId(null);
      setError(null);
      try {
        const res = await fetchTranscript({
          signal: controller.signal,
          data: withMetadataCookies(signedIn, {
            id: videoId,
            languageCode,
            vssId,
          }),
        });
        if (controller.signal.aborted) return;
        if (res.videoId !== videoId || res.vssId !== vssId || res.languageCode !== languageCode) {
          throw new Error("The requested caption track is no longer available.");
        }
        setResult(res);
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Failed to load transcript.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => {
      controller.abort();
    };
  }, [videoId, selectedTrack, signedIn, retry]);

  // Deferred so typing stays responsive while a multi-thousand-cue list
  // re-filters and re-renders.
  const deferredQuery = useDeferredValue(searchQuery);
  const filteredCues = useMemo(() => {
    if (!deferredQuery.trim()) return cues;
    const q = deferredQuery.toLowerCase().trim();
    return cues.filter((cue) => cue.text.toLowerCase().includes(q));
  }, [cues, deferredQuery]);

  // One compiled pattern shared by every row — not one per cue per render.
  const highlightRe = useMemo(() => {
    const q = deferredQuery.trim();
    return q ? new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi") : null;
  }, [deferredQuery]);

  // Copy helper
  const handleCopy = async (type: "plain" | "timestamps" | "srt" | "vtt" | "json") => {
    if (!cues.length) return;
    try {
      let content = "";
      if (type === "plain") content = cuesToPlainText(cues);
      else if (type === "timestamps") content = cuesToTimestampedText(cues);
      else if (type === "srt") content = cuesToSrt(cues);
      else if (type === "vtt") content = cuesToVtt(cues);
      else if (type === "json") content = cuesToJson(cues);

      await navigator.clipboard.writeText(content);
      setCopiedType(type);
      toast.success(
        type === "plain"
          ? "Plain text copied to clipboard"
          : type === "timestamps"
            ? "Transcript with timestamps copied"
            : `${type.toUpperCase()} content copied`,
      );
      setTimeout(() => setCopiedType(null), 2000);
    } catch {
      toast.error("Could not copy transcript to clipboard.");
    }
  };

  // Subtitle / text download helper
  const handleDownload = (format: "txt" | "srt" | "vtt" | "json") => {
    if (!cues.length) return;
    try {
      let content = "";
      let mime = "text/plain";
      if (format === "txt") {
        content = showTimestamps ? cuesToTimestampedText(cues) : cuesToPlainText(cues);
      } else if (format === "srt") {
        content = cuesToSrt(cues);
      } else if (format === "vtt") {
        content = cuesToVtt(cues);
        mime = "text/vtt";
      } else if (format === "json") {
        content = cuesToJson(cues);
        mime = "application/json";
      }

      const blob = new Blob([content], { type: `${mime};charset=utf-8` });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const cleanTitle = videoTitle.replace(/[^\w\s-]/g, "").trim() || "transcript";
      const lang = selectedTrack?.languageCode || "en";
      a.href = url;
      a.download = `${cleanTitle}.${lang}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded .${format} transcript`);
    } catch {
      toast.error(`Could not download .${format} file.`);
    }
  };

  // NLE Timeline & Marker Export Helper
  const handleNleExport = (format: NLEExportFormat) => {
    if (!cues.length) {
      toast.error("No transcript cues available to export.");
      return;
    }
    try {
      const result = exportNLETimeline(format, cues, {
        sequenceTitle: videoTitle,
        fps: 24,
      });

      const blob = new Blob([result.content], { type: result.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = result.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      const target = NLE_FORMAT_OPTIONS.find((f) => f.id === format);
      toast.success(`Exported ${target?.name || format} (${cues.length} cues)`);
      setShowNleMenu(false);
    } catch (err) {
      toast.error(`Failed to export NLE markers: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
  };

  // AI Prompt Copy Helper
  const handleCopyAiPrompt = async (templateId: string) => {
    const template = AI_PROMPT_TEMPLATES.find((t) => t.id === templateId);
    if (!template || !cues.length) return;
    try {
      const text = showTimestamps ? cuesToTimestampedText(cues) : cuesToPlainText(cues);
      const fullPrompt = template.prompt(videoTitle, text);
      await navigator.clipboard.writeText(fullPrompt);
      toast.success(`Copied "${template.name}" prompt + transcript for ChatGPT / Grok!`);
    } catch {
      toast.error("Could not copy AI prompt.");
    }
  };

  const handleCueClick = (cue: TranscriptCue) => {
    setActiveCueId(cue.id);
    if (onSeek) onSeek(cue.start);
  };

  return (
    <div className="rounded-xl bg-surface/90 border border-border overflow-hidden shadow-lg">
      {/* Header Bar */}
      <div className="p-4 sm:p-5 border-b border-border bg-elevated/40 flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <FileText className="size-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-sm sm:text-base text-fg">Full Transcript & Captions</h3>
                {selectedTrack ? (
                  <span className="inline-flex items-center rounded-md bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent">
                    {selectedTrack.languageName}
                    {selectedTrack.kind === "asr" ? " (Auto)" : ""}
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-subtle mt-0.5 flex items-center gap-2 flex-wrap">
                <span>~{readingMinutes} min read</span>
                <span>·</span>
                <span>{totalWords.toLocaleString()} words</span>
                <span>·</span>
                <span>{cues.length} cues</span>
              </p>
            </div>
          </div>

          {/* Language Track Selector */}
          {captions.length > 1 ? (
            <div className="flex items-center gap-2">
              <Languages className="size-4 text-subtle shrink-0" />
              <select
                aria-label="Caption language"
                value={`${selectedTrack?.languageCode}:${selectedTrack?.vssId}`}
                onChange={(e) => {
                  const [code, vss] = e.target.value.split(":");
                  const found = captions.find((c) => c.languageCode === code && c.vssId === vss);
                  if (found) setSelectedTrack(found);
                }}
                className="rounded-lg bg-surface border border-border px-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none cursor-pointer"
              >
                {captions.map((c) => (
                  <option key={`${c.languageCode}:${c.vssId}`} value={`${c.languageCode}:${c.vssId}`}>
                    {c.languageName} {c.kind === "asr" ? "(Auto-generated)" : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        {/* Action Controls & Search Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          {/* Live Search */}
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-subtle pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search transcript..."
              aria-label="Search transcript"
              className="w-full rounded-lg bg-surface/80 border border-border/80 pl-8 pr-8 py-1.5 text-xs text-fg placeholder:text-subtle focus:border-accent focus:outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-subtle hover:text-fg cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          {/* Action Buttons */}
          <fieldset disabled={!cues.length} className="flex min-w-0 items-center gap-2 flex-wrap disabled:opacity-60">
            {/* Timestamp Toggle */}
            <Button
              variant={showTimestamps ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setShowTimestamps(!showTimestamps)}
              title="Toggle timestamps"
              className="text-xs h-8 px-2.5"
            >
              <Clock className="size-3.5 mr-1" />
              {showTimestamps ? "Timestamps ON" : "Timestamps OFF"}
            </Button>

            {/* AI Prompts Button */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowAiPrompts(!showAiPrompts)}
              className={cn("text-xs h-8 px-2.5", showAiPrompts && "bg-accent/15 border-accent text-accent")}
            >
              <Sparkles className="size-3.5 mr-1.5 text-warn" />
              AI Prompts
            </Button>

            {/* NLE Marker & Timeline Exporter Dropdown */}
            <div className="relative" ref={nleMenuRef}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowNleMenu(!showNleMenu)}
                className={cn(
                  "text-xs h-8 px-2.5 font-medium transition-colors",
                  showNleMenu ? "bg-accent/15 border-accent text-accent" : "text-fg hover:text-accent hover:border-accent/40",
                )}
                title="Export markers for DaVinci Resolve, Final Cut Pro, Premiere Pro, Audacity"
              >
                <Film className="size-3.5 mr-1.5 text-accent" />
                Export NLE Markers
                <ChevronDown className={cn("size-3 ml-1 transition-transform", showNleMenu && "rotate-180")} />
              </Button>

              {/* NLE Dropdown Popover */}
              {showNleMenu ? (
                <div className="absolute right-0 top-full mt-1.5 z-30 w-72 rounded-xl bg-surface border border-border shadow-2xl p-2 animate-in fade-in zoom-in-95 duration-150">
                  <div className="px-2.5 py-1.5 border-b border-border/70 mb-1 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-fg tracking-wide uppercase">
                      Export NLE Markers & Timeline
                    </span>
                    <span className="text-[10px] text-subtle font-mono">{cues.length} cues</span>
                  </div>
                  <div className="space-y-1">
                    {NLE_FORMAT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleNleExport(opt.id)}
                        className="w-full text-left rounded-lg p-2 hover:bg-elevated transition-colors flex items-start gap-2.5 group cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-fg group-hover:text-accent">
                              {opt.name}
                            </span>
                            <span
                              className={cn(
                                "text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border",
                                opt.color,
                              )}
                            >
                              {opt.ext}
                            </span>
                          </div>
                          <p className="text-[10px] text-muted line-clamp-1 mt-0.5">{opt.desc}</p>
                        </div>
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-border/70 px-2 text-[10px] text-subtle flex items-center justify-between">
                    <span>Includes exact SMPTE frame alignment</span>
                    <Download className="size-3 text-subtle" />
                  </div>
                </div>
              ) : null}
            </div>

            {/* Quick Copy Menu */}
            <div className="flex items-center rounded-lg bg-surface border border-border p-0.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleCopy(showTimestamps ? "timestamps" : "plain")}
                className="text-xs h-7 px-2.5 text-fg hover:text-accent"
              >
                {copiedType ? <Check className="size-3.5 mr-1 text-success" /> : <Copy className="size-3.5 mr-1" />}
                Copy Text
              </Button>
            </div>

            {/* Download Dropdown */}
            <div className="flex items-center rounded-lg bg-surface border border-border p-0.5">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleDownload("txt")}
                className="text-xs h-7 px-2 text-fg hover:text-accent"
                title="Download TXT"
              >
                TXT
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleDownload("srt")}
                className="text-xs h-7 px-2 text-fg hover:text-accent"
                title="Download SRT Subtitles"
              >
                SRT
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleDownload("vtt")}
                className="text-xs h-7 px-2 text-fg hover:text-accent"
                title="Download WebVTT"
              >
                VTT
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleDownload("json")}
                className="text-xs h-7 px-2 text-fg hover:text-accent"
                title="Download JSON Cues"
              >
                JSON
              </Button>
            </div>
          </fieldset>
        </div>

        {/* AI Prompt Templates Tray (Expandable) */}
        {showAiPrompts && cues.length > 0 ? (
          <div className="mt-2 rounded-lg bg-surface/90 border border-accent/30 p-3.5 rise">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-4 text-warn" />
                <span className="font-semibold text-xs text-fg">1-Click AI Prompts (ChatGPT / Claude / Grok)</span>
              </div>
              <span className="text-[11px] text-subtle">Click any template to copy with full transcript</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {AI_PROMPT_TEMPLATES.map((tmpl) => (
                <button
                  key={tmpl.id}
                  type="button"
                  onClick={() => void handleCopyAiPrompt(tmpl.id)}
                  className="flex items-start gap-2.5 rounded-lg border border-border/80 bg-elevated/60 p-2.5 text-left transition-interactive hover:border-accent hover:bg-elevated cursor-pointer group"
                >
                  <span className="text-base">{tmpl.emoji}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-xs text-fg group-hover:text-accent">{tmpl.name}</span>
                      <Copy className="size-3 text-subtle opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>
                    <p className="text-[11px] text-muted line-clamp-1 mt-0.5">{tmpl.description}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* Transcript Body / Cue Stream */}
      <div className="relative">
        {loading ? (
          <div className="flex flex-col items-center justify-center p-12 text-center text-muted">
            <Loader2 className="size-6 animate-spin text-accent mb-2" />
            <p className="text-xs">Fetching transcript segments from YouTube...</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-muted">
            <p className="text-xs text-danger mb-2 font-medium">{error}</p>
            <p className="text-[11px] text-subtle">
              Captions may be restricted or auto-translation timed out for this video.
            </p>
            <Button type="button" size="sm" onClick={() => setRetry((n) => n + 1)}>Retry captions</Button>
          </div>
        ) : !filteredCues.length ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-muted">
            <Search className="size-5 text-subtle mb-1.5" />
            <p className="text-xs">No transcript cues match "{searchQuery}"</p>
          </div>
        ) : (
            <VirtualRows
              items={filteredCues}
              className="max-h-[380px] overflow-y-auto p-3 sm:p-4"
              getKey={(cue) => cue.id}
              estimateSize={40}
              gap={6}
              renderRow={(cue, index) => {
                const isActive = activeCueId === cue.id;
                return (
                  // Both the pill and the text are real buttons, matching
                  // TranscriptStudio. As a click-only <div> with a bubbling-only
                  // pill, seeking was unreachable by keyboard entirely — and
                  // completely gone once timestamps were toggled off.
                  <div
                    className={cn(
                      "group flex items-start gap-3 rounded-lg p-2 transition-interactive",
                      index > 0 && !isActive && "border-t-border/20",
                      isActive
                        ? "bg-accent/15 border border-accent/40 shadow-sm"
                        : "hover:bg-elevated/70 hover:border-border/50 border border-transparent",
                    )}
                  >
                    {/* Timestamp Pill */}
                    {showTimestamps ? (
                      <button
                        type="button"
                        onClick={() => handleCueClick(cue)}
                        title={`Jump to ${cue.startFormatted}`}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-mono font-medium shrink-0 transition-colors cursor-pointer",
                          isActive
                            ? "bg-accent text-accent-fg"
                            : "bg-elevated text-accent group-hover:bg-accent/20 group-hover:text-fg",
                        )}
                      >
                        <Play className="size-2.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                        {cue.startFormatted}
                      </button>
                    ) : null}

                    {/* Cue Text */}
                    <button
                      type="button"
                      onClick={() => handleCueClick(cue)}
                      title={`Jump to ${cue.startFormatted}`}
                      className="text-xs text-fg leading-relaxed flex-1 select-text text-left cursor-pointer bg-transparent border-0 p-0 rounded-sm focus:outline-hidden focus:ring-1 focus:ring-accent/40"
                    >
                      {highlightRe ? (
                        <HighlightText text={cue.text} pattern={highlightRe} />
                      ) : (
                        cue.text
                      )}
                    </button>
                  </div>
                );
              }}
            />
        )}
      </div>

      {/* Footer Info */}
      <div className="p-3 bg-elevated/30 border-t border-border flex items-center justify-between text-[11px] text-subtle">
        <span>Click any timestamp to jump to that moment in the video</span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleCopy("plain")}
            className="hover:text-fg cursor-pointer"
          >
            Copy Clean Text
          </button>
          <span>·</span>
          <button
            type="button"
            onClick={() => void handleCopy("timestamps")}
            className="hover:text-fg cursor-pointer"
          >
            Copy with Times
          </button>
        </div>
      </div>
    </div>
  );
}

function HighlightText({ text, pattern }: { text: string; pattern: RegExp }) {
  // split() keeps the single capture group in odd slots — no per-part compare.
  return (
    <>
      {text.split(pattern).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="bg-warn/30 text-warn rounded px-0.5">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

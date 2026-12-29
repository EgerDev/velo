import { lazy, Suspense, useEffect, useId, useLayoutEffect, useState, type ClipboardEvent, type FormEvent, type RefObject } from "react";
import {
  AlertTriangle,
  ClipboardPaste,
  Clock,
  Download as DownloadIcon,
  Gauge,
  Heart,
  Link2,
  Loader2,
  Pencil,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import type { MediaCacheScope } from "@/lib/media-cache-owner";
import { Button } from "@/components/ui/button";
import { SampleChipRow } from "@/components/sample-chips";
import { Skeleton } from "@/components/ui/skeleton";
import { SAMPLES, useDraftUrl } from "@/lib/home-draft";
import { formatAsPreset } from "@/lib/home-format";
import type { ResultsView } from "@/lib/home-draft";
import type { DownloadProgress } from "@/lib/download-client";
import { formatDuration, parsePlaylistId, parseVideoId, type ResolvedVideo, type VideoFormat, type VideoPreset } from "@/lib/youtube";
import { parseChannelInput } from "@/lib/youtube-channel";
import { canonicalizeYoutubeUrl, parseUrlTimestamp } from "@/lib/url-tools";
import { usePreferencesStore } from "@/lib/preferences-store";
import { hydrateRecentSearches, useRecentSearchesStore } from "@/lib/recent-searches-store";
import type { ArchivePostprocessOptions } from "@/lib/archive-postprocess";
import type { AudioTrack } from "@/lib/audio-tracks";

const loadResultList = () => import("@/components/result-list");
const ResultList = lazy(() => loadResultList().then((module) => ({ default: module.ResultList })));
const loadVideoPanel = () => import("@/components/video-panel");
const VideoPanel = lazy(() => loadVideoPanel().then((module) => ({ default: module.VideoPanel })));
export type FallbackPrompt = {
  scope: MediaCacheScope;
  target: ResolvedVideo;
  requestedPreset: VideoPreset;
  fallbackPreset: VideoPreset;
  errorText?: string;
  postprocess?: ArchivePostprocessOptions;
  audioTrack?: import("@/lib/download-variant").AudioTrackSelection | null;
};

export function HomeSingle(props: {
  urlRef: RefObject<string>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  status: "idle" | "loading" | "error";
  error: string | null;
  isPending: boolean;
  signedIn: boolean;
  video: ResolvedVideo | null;
  selected: VideoPreset | null;
  downloading: boolean;
  progress: DownloadProgress | null;
  results: ResultsView | null;
  fallbackPrompt: FallbackPrompt | null;
  archiveOptions: ArchivePostprocessOptions;
  onArchiveOptions: (next: ArchivePostprocessOptions) => void;
  audioTracks: AudioTrack[];
  audioTrackKey: string | null;
  onAudioTrackKey: (key: string) => void;
  onUrl: (value: string) => void;
  onLookup: (raw?: string) => void;
  onClearError: () => void;
  onDownload: (target: ResolvedVideo, preset: VideoPreset, usedFallback?: boolean, postprocess?: ArchivePostprocessOptions, track?: FallbackPrompt["audioTrack"]) => void;
  onDownloadClip: (target: ResolvedVideo, preset: VideoPreset, range: { start: number; end: number }) => void;
  onSelectPreset: (id: string | null) => void;
  onResetVideo: () => void;
  onFallback: (prompt: FallbackPrompt | null) => void;
  onQueueIds?: (videoIds: string[]) => void;
  onOpenTranscript?: (videoUrl: string) => void;
  onWatchChannel?: (channelUrl: string, author?: string) => void;
  initialClipStart?: number | null;
}) {
  // Match the resolver's precedence. Overlap the likely panel download
  // with the lookup without fetching the editor for every search.
  useEffect(() => {
    if (props.status !== "loading") return;
    const preload = parseVideoId(props.urlRef.current.trim()) ? loadVideoPanel : loadResultList;
    void preload().catch(() => undefined); // React.lazy handles errors on actual use.
  }, [props.status, props.urlRef]);

  useEffect(hydrateRecentSearches, []);
  const recentSearches = useRecentSearchesStore((s) => s.items);
  const recordSearch = useRecentSearchesStore((s) => s.record);
  const removeSearch = useRecentSearchesStore((s) => s.remove);
  const clearSearches = useRecentSearchesStore((s) => s.clear);

  const lookupAndRecord = (raw?: string) => {
    const candidate = (raw ?? props.urlRef.current).trim();
    if (candidate && !parseVideoId(candidate) && !parsePlaylistId(candidate) && !parseChannelInput(candidate)) {
      recordSearch(candidate);
    }
    props.onLookup(raw);
  };

  return (
    <>
      <UrlForm
        urlRef={props.urlRef}
        searchInputRef={props.searchInputRef}
        status={props.status}
        video={props.video}
        onUrl={props.onUrl}
        onLookup={lookupAndRecord}
      />

      {!props.video && !props.results ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <SampleChipRow className="mt-0" samples={SAMPLES} onPick={(sample) => void lookupAndRecord(sample.query)} />
          {props.signedIn ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void props.onLookup("https://www.youtube.com/playlist?list=WL")}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border bg-surface/80 px-2.5 py-1 text-[11px] font-medium text-muted hover:border-accent/40 hover:text-fg transition-colors cursor-pointer"
              >
                <Clock className="size-3 text-accent" />
                Watch Later
              </button>
              <button
                type="button"
                onClick={() => void props.onLookup("https://www.youtube.com/playlist?list=LL")}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border bg-surface/80 px-2.5 py-1 text-[11px] font-medium text-muted hover:border-accent/40 hover:text-fg transition-colors cursor-pointer"
              >
                <Heart className="size-3 text-accent" />
                Liked Videos
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {recentSearches.length > 0 && !props.video ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">Recent:</span>
          {recentSearches.map((q) => (
            <span
              key={q}
              className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-surface/70 pl-2.5 pr-1.5 py-0.5 text-muted hover:border-accent/40"
            >
              <button
                type="button"
                onClick={() => {
                  props.onUrl(q);
                  lookupAndRecord(q);
                }}
                className="min-h-[44px] min-w-[44px] max-w-[160px] cursor-pointer truncate hover:text-fg"
              >
                {q}
              </button>
              <button
                type="button"
                onClick={() => removeSearch(q)}
                aria-label={`Remove recent search ${q}`}
                className="grid size-[44px] shrink-0 cursor-pointer place-items-center rounded-full text-subtle hover:text-fg"
              >
                <X className="size-2.5" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={clearSearches}
            className="ml-1 min-h-[44px] min-w-[44px] cursor-pointer text-[11px] text-subtle hover:text-fg"
          >
            Clear
          </button>
        </div>
      ) : null}

      {props.status === "error" && props.error ? (
        <div className="panel rise mt-5 overflow-hidden border border-danger/30 bg-danger/10 p-4 sm:p-5 text-fg shadow-lg" role="alert">
          <div className="flex items-start gap-3.5">
            <div className="rounded-xl bg-danger/20 p-2 text-danger shrink-0 mt-0.5">
              <AlertTriangle className="size-5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-sm sm:text-base text-danger">Couldn’t resolve that link</h3>
              <p className="mt-1 text-xs sm:text-sm text-muted leading-relaxed">{props.error}</p>
              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-[44px] whitespace-normal py-2 text-xs bg-surface/80 hover:bg-elevated"
                  onClick={() => {
                    props.onClearError();
                    props.searchInputRef.current?.focus();
                  }}
                >
                  Clear input
                </Button>
                <Button type="button" variant="secondary" size="sm" className="h-auto min-h-[44px] whitespace-normal py-2 text-xs" onClick={() => void props.onLookup(SAMPLES[0].query)}>
                  Try the 4K HDR demo
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {props.fallbackPrompt ? (
        <div className="panel rise mt-5 border border-warn/30 bg-warn/10 p-4 sm:p-5 text-fg" role="alert">
          <div className="flex items-start gap-3">
            <div className="rounded-full bg-warn/20 p-2 text-warn shrink-0">
              <AlertTriangle className="size-5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-base text-warn">
                {props.fallbackPrompt.requestedPreset.title} was restricted by YouTube
              </h3>
              <p className="mt-1 text-sm text-muted">
                YouTube blocked direct downloading for{" "}
                <strong className="text-fg">{props.fallbackPrompt.requestedPreset.title}</strong> without signed-in session
                credentials.
              </p>
              <p className="mt-2 text-sm text-fg">
                Continue and save in <strong className="text-warn">{props.fallbackPrompt.fallbackPreset.title}</strong> instead?
              </p>
              <div className="mt-4 flex flex-wrap gap-2.5">
                <Button
                  type="button"
                  className="h-auto min-h-[44px] whitespace-normal py-2 font-medium"
                  onClick={() => {
                    const prompt = props.fallbackPrompt;
                    if (!prompt || prompt.scope.signal.aborted) return;
                    props.onFallback(null);
                    void props.onDownload(prompt.target, prompt.fallbackPreset, true, prompt.postprocess, prompt.audioTrack);
                  }}
                >
                  <DownloadIcon className="size-4 mr-1.5" />
                  Save {props.fallbackPrompt.fallbackPreset.title}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-[44px]"
                  onClick={() => {
                    props.onFallback(null);
                    const el = document.getElementById("session-cookies");
                    if (el) el.scrollIntoView({ behavior: "smooth" });
                    else toast.info("Import your YouTube session cookies below to unlock full resolution.");
                  }}
                >
                  Import Cookies
                </Button>
                <Button type="button" variant="ghost" className="min-h-[44px] text-muted hover:text-fg" onClick={() => props.onFallback(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {props.status === "loading" ? (
        <div className="panel mt-8 overflow-hidden">
          <Skeleton className="aspect-video w-full rounded-none" />
          <div className="space-y-3 p-5">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <div className="grid grid-cols-2 gap-2 pt-2">
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
          </div>
        </div>
      ) : null}

      {props.video && props.status !== "loading" ? (
        <Suspense fallback={<VideoPanelSkeleton />}>
          <VideoPanel
            key={`${props.video.id}:${props.initialClipStart ?? 0}`}
            video={props.video}
            signedIn={props.signedIn}
            selected={props.selected}
            downloading={props.downloading}
            progress={props.progress}
            archiveOptions={props.archiveOptions}
            onArchiveOptions={props.onArchiveOptions}
            audioTracks={props.audioTracks}
            audioTrackKey={props.audioTrackKey}
            onAudioTrackKey={props.onAudioTrackKey}
            canGoBack={Boolean(props.results)}
            onSelect={props.onSelectPreset}
            onDownload={() => {
              if (props.isPending) {
                toast.error("Still checking your session.");
                return;
              }
              if (props.video && props.selected) void props.onDownload(props.video, props.selected);
            }}
            onDownloadClip={(range) => {
              if (props.isPending) {
                toast.error("Still checking your session.");
                return;
              }
              if (props.video && props.selected) void props.onDownloadClip(props.video, props.selected, range);
            }}
            onDownloadFormat={(format: VideoFormat) => {
              if (!props.video) return;
              void props.onDownload(props.video, formatAsPreset(format, props.video.formats));
            }}
            onReset={props.onResetVideo}
            initialClipStart={props.initialClipStart}
            onQueueIds={props.onQueueIds}
            onOpenTranscript={props.onOpenTranscript}
            onWatchChannel={props.onWatchChannel}
          />
        </Suspense>
      ) : null}

      {props.results && !props.video ? (
        <Suspense fallback={<Skeleton className="mt-8 h-64 w-full rounded-2xl" />}>
          <ResultList
            key={props.results.kind}
            title={props.results.kind === "search" ? "Search" : props.results.playlist.title}
            subtitle={props.results.kind === "search" ? props.results.query : collectionSubtitle(props.results.playlist)}
            items={props.results.kind === "search" ? props.results.items : props.results.playlist.items}
            onPick={(item) => void props.onLookup(`https://www.youtube.com/watch?v=${item.id}`)}
            onQueueIds={props.onQueueIds}
            onOpenTranscript={props.onOpenTranscript}
            onWatchChannel={props.onWatchChannel}
          />
        </Suspense>
      ) : null}
    </>
  );
}

function collectionSubtitle(playlist: {
  author: string;
  total: string | null;
  totalItems: number | null;
  truncated: boolean;
  items: unknown[];
}): string {
  const parts = [playlist.author];
  if (playlist.totalItems != null) parts.push(`${playlist.totalItems.toLocaleString()} videos`);
  else if (playlist.total) parts.push(playlist.total);
  parts.push(
    playlist.truncated
      ? `showing the first ${playlist.items.length}`
      : `${playlist.items.length} shown`,
  );
  return parts.filter(Boolean).join(" · ");
}

function VideoPanelSkeleton() {
  return (
    <div className="panel mt-8 overflow-hidden" aria-busy="true" aria-label="Loading video details">
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="space-y-3 p-5">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <div className="grid grid-cols-2 gap-2 pt-2">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      </div>
    </div>
  );
}

/**
 * The link box on its own: the only subscriber to the draft text, so a
 * keystroke re-renders this form and nothing above or beside it.
 */
function UrlForm(props: {
  urlRef: RefObject<string>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  status: "idle" | "loading" | "error";
  video: ResolvedVideo | null;
  onUrl: (value: string) => void;
  onLookup: (raw?: string) => void;
}) {
  const url = useDraftUrl((s) => s.url);
  const [editing, setEditing] = useState(false);
  const compact = props.video && !editing && props.status === "idle" && url === props.video.url;
  const [emptySubmit, setEmptySubmit] = useState(false);
  const hintId = useId();
  const showHint = emptySubmit && !url.trim();

  // Samples, recent searches and palette commands can replace the draft directly.
  useEffect(() => {
    if (emptySubmit && url.trim()) setEmptySubmit(false);
  }, [emptySubmit, url]);

  // A successful lookup can finish while the field still has focus (Enter or paste).
  // Release it so the keyboard closes and "/" can focus it again.
  useLayoutEffect(() => {
    if (props.video) {
      setEditing(false);
      props.searchInputRef.current?.blur();
    }
  }, [props.video, props.searchInputRef]);

  const channelRef = parseChannelInput(url);
  const submitKind = parseVideoId(url) ? "fetch" : parsePlaylistId(url) || channelRef ? "playlist" : url.trim() ? "search" : "idle";
  const submitLabel = submitKind === "search" ? "Search" : submitKind === "playlist" ? "Open collection" : "Fetch";
  const SubmitIcon = submitKind === "search" ? Search : submitKind === "playlist" ? Link2 : Gauge;
  const detectedTs = parseUrlTimestamp(url);
  const canonical = submitKind === "fetch" || submitKind === "playlist" ? canonicalizeYoutubeUrl(url, { keepPlaylist: true }) : null;
  const hasTrackingJunk = Boolean(canonical && canonical !== url.trim() && /[?&](?:si|pp|feature|ab_channel|utm_)=/i.test(url));

  function updateDraft(value: string) {
    setEmptySubmit(false);
    props.onUrl(value);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (props.status === "loading") return;
    const typed = props.searchInputRef.current?.value ?? props.urlRef.current;
    if (!typed.trim()) {
      setEmptySubmit(true);
      props.searchInputRef.current?.focus();
      return;
    }
    setEmptySubmit(false);
    props.onLookup(typed);
  }

  function shouldFetchPaste(text: string) {
    return usePreferencesStore.getState().autoPasteFetch &&
      Boolean(parseVideoId(text) || parsePlaylistId(text) || parseChannelInput(text));
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData?.getData("text")?.trim();
    if (!text || !shouldFetchPaste(text)) return;
    event.preventDefault();
    updateDraft(text);
    props.onLookup(text);
  }

  async function pasteFromClipboard() {
    const input = props.searchInputRef.current;
    if (!input) return;
    try {
      if (!navigator.clipboard?.readText) {
        toast.info("Press Cmd/Ctrl+V inside the link box to paste.");
        props.searchInputRef.current?.focus();
        return;
      }
      const text = (await navigator.clipboard.readText()).trim();
      if (input !== props.searchInputRef.current || input.value) return;
      if (!text) {
        toast.info("Clipboard is empty.");
        return;
      }
      updateDraft(text);
      if (shouldFetchPaste(text)) props.onLookup(text);
      else input.focus();
    } catch {
      toast.info("Clipboard access blocked — press Cmd/Ctrl+V to paste.");
      props.searchInputRef.current?.focus();
    }
  }

  return (
    <div className={compact ? "mt-1" : "mt-4"}>
      <form
        className={compact
          ? "flex items-center gap-2"
          : "group relative flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-2xl bg-surface/90 p-2 border border-border shadow-lg backdrop-blur-xl focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/20 transition-interactive duration-200"}
        onSubmit={onSubmit}
      >
        <div className="relative flex flex-1 items-center min-w-0">
          {submitKind === "fetch" || submitKind === "playlist" ? (
            <Link2 className="pointer-events-none absolute left-3 size-4 text-accent" />
          ) : (
            <Search className="pointer-events-none absolute left-3 size-4 text-subtle group-focus-within:text-fg transition-colors" />
          )}
          <input
            ref={props.searchInputRef}
            name="url"
            value={url}
            tabIndex={compact ? -1 : undefined}
            onFocus={() => setEditing(true)}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.repeat && !event.nativeEvent.isComposing) setEmptySubmit(false);
            }}
            onPaste={onPaste}
            placeholder="Paste a YouTube link or search..."
            aria-label="YouTube link or search"
            aria-invalid={showHint || undefined}
            aria-describedby={showHint ? hintId : undefined}
            className={compact
              ? "min-h-[44px] min-w-0 w-full truncate bg-transparent pl-10 text-xs text-muted"
              : "min-h-[44px] min-w-0 w-full bg-transparent pl-10 pr-2.5 text-base text-fg placeholder:text-subtle font-sans"}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
          {compact ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] shrink-0 text-accent"
              title="Edit link (/)"
              onClick={() => {
                props.searchInputRef.current?.focus();
                props.searchInputRef.current?.select();
              }}
            >
              <Pencil />
              Edit link
            </Button>
          ) : url ? (
            <button
              type="button"
              aria-label="Clear input"
              onClick={() => {
                updateDraft("");
                props.searchInputRef.current?.focus();
              }}
              className="flex size-[44px] shrink-0 items-center justify-center rounded-full text-subtle hover:text-fg hover:bg-elevated transition-colors mr-1.5 cursor-pointer"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Paste from clipboard"
              title="Paste link from clipboard"
              onClick={() => void pasteFromClipboard()}
              className="flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-border bg-elevated/70 px-2.5 text-[11px] font-medium text-muted hover:text-fg hover:border-border-strong transition-colors mr-1.5 cursor-pointer"
            >
              <ClipboardPaste className="size-3" />
              Paste
            </button>
          )}
        </div>
        {!compact ? (
          <Button
            type="submit"
            className="min-h-[44px] min-w-24 px-4 text-xs font-semibold rounded-xl sm:flex-none bg-accent text-accent-fg hover:opacity-90 transition-interactive shadow-sm shrink-0"
            disabled={props.status === "loading"}
          >
            {props.status === "loading" ? (
              <Loader2 className="size-3.5 animate-spin mr-1.5" />
            ) : (
              <SubmitIcon className="size-3.5 mr-1.5" />
            )}
            {props.status === "loading" ? "Working…" : submitLabel}
          </Button>
        ) : null}
      </form>

      {showHint ? (
        <p id={hintId} role="alert" className="mt-2 px-1 text-sm text-muted">
          Paste a YouTube link or search for a video.
        </p>
      ) : null}

      {!compact && (detectedTs !== null || hasTrackingJunk) ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 px-1 text-[11px]">
          {detectedTs !== null ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 font-mono text-accent">
              <Clock className="size-3" />
              Timestamp detected: {formatDuration(detectedTs)} (pre-fills Trimmer)
            </span>
          ) : null}
          {hasTrackingJunk && canonical ? (
            <button
              type="button"
              onClick={() => {
                props.onUrl(canonical);
                toast.success("Tracking parameters stripped.");
              }}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border bg-elevated/80 px-2.5 py-0.5 font-mono text-muted hover:text-fg hover:border-accent/40 transition-colors cursor-pointer"
            >
              <Sparkles className="size-3 text-accent" />
              Strip tracking params
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

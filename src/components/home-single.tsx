import { lazy, Suspense, useEffect, type FormEvent, type RefObject } from "react";
import { AlertTriangle, Download as DownloadIcon, Gauge, Link2, Loader2, Search, X } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import type { MediaCacheScope } from "@/lib/media-cache-owner";
import { Button } from "@/components/ui/button";
import { ResultList } from "@/components/result-list";
import { SampleChipRow } from "@/components/sample-chips";
import { Skeleton } from "@/components/ui/skeleton";
import { SAMPLES, useDraftUrl } from "@/lib/home-draft";
import { formatAsPreset } from "@/lib/home-format";
import type { ResultsView } from "@/lib/home-draft";
import type { DownloadProgress, OfferedFile } from "@/lib/download-client";
import { parsePlaylistId, parseVideoId, type ResolvedVideo, type VideoFormat, type VideoPreset } from "@/lib/youtube";
import { parseChannelInput } from "@/lib/youtube-channel";
import type { ArchivePostprocessOptions } from "@/lib/archive-postprocess";
import type { AudioTrack } from "@/lib/audio-tracks";

const loadVideoPanel = () => import("@/components/video-panel");
const VideoPanel = lazy(() => loadVideoPanel().then((module) => ({ default: module.VideoPanel })));
const SaveStage = lazy(() =>
  import("@/components/save-stage").then((module) => ({ default: module.SaveStage })),
);

export type FallbackPrompt = {
  scope: MediaCacheScope;
  target: ResolvedVideo;
  requestedPreset: VideoPreset;
  fallbackPreset: VideoPreset;
  errorText?: string;
  postprocess?: ArchivePostprocessOptions;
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
  offer: OfferedFile[] | null;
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
  onDownload: (target: ResolvedVideo, preset: VideoPreset, usedFallback?: boolean, postprocess?: ArchivePostprocessOptions) => void;
  onDownloadClip: (target: ResolvedVideo, preset: VideoPreset, range: { start: number; end: number }) => void;
  onSelectPreset: (id: string | null) => void;
  onResetVideo: () => void;
  onCloseOffer: () => void;
  onFallback: (prompt: FallbackPrompt | null) => void;
}) {
  // Start the video chunk while the server resolves the URL. The panel is
  // intentionally absent from the initial module graph: most visits only need
  // the link field.
  useEffect(() => {
    if (props.status === "loading" || props.video) void loadVideoPanel();
  }, [props.status, props.video]);

  return (
    <>
      <UrlForm
        urlRef={props.urlRef}
        searchInputRef={props.searchInputRef}
        status={props.status}
        onUrl={props.onUrl}
        onLookup={props.onLookup}
      />

      <SampleChipRow samples={SAMPLES} onPick={(sample) => void props.onLookup(sample.query)} />

      {props.error ? (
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
                  className="h-8 text-xs bg-surface/80 hover:bg-elevated"
                  onClick={props.onClearError}
                >
                  Clear input
                </Button>
                <Button type="button" variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void props.onLookup(SAMPLES[0].query)}>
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
                  className="h-10 font-medium"
                  onClick={() => {
                    const prompt = props.fallbackPrompt;
                    if (!prompt || prompt.scope.signal.aborted) return;
                    props.onFallback(null);
                    void props.onDownload(prompt.target, prompt.fallbackPreset, true, prompt.postprocess);
                  }}
                >
                  <DownloadIcon className="size-4 mr-1.5" />
                  Save {props.fallbackPrompt.fallbackPreset.title}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="h-10"
                  onClick={() => {
                    props.onFallback(null);
                    const el = document.getElementById("session-cookies");
                    if (el) el.scrollIntoView({ behavior: "smooth" });
                    else toast.info("Import your YouTube session cookies below to unlock full resolution.");
                  }}
                >
                  Import Cookies
                </Button>
                <Button type="button" variant="ghost" className="h-10 text-muted hover:text-fg" onClick={() => props.onFallback(null)}>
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
          />
        </Suspense>
      ) : null}

      {props.offer && props.video ? (
        <Suspense fallback={null}>
          <SaveStage
            files={props.offer}
            videoId={props.video.id}
            thumbnail={props.video.thumbnail}
            onClose={props.onCloseOffer}
          />
        </Suspense>
      ) : null}

      {props.results?.kind === "search" && !props.video ? (
        <ResultList
          title="Search"
          subtitle={props.results.query}
          items={props.results.items}
          onPick={(item) => void props.onLookup(`https://www.youtube.com/watch?v=${item.id}`)}
        />
      ) : null}

      {props.results?.kind === "playlist" && !props.video ? (
        <ResultList
          title={props.results.playlist.title}
          subtitle={collectionSubtitle(props.results.playlist)}
          items={props.results.playlist.items}
          onPick={(item) => void props.onLookup(`https://www.youtube.com/watch?v=${item.id}`)}
        />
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
  onUrl: (value: string) => void;
  onLookup: (raw?: string) => void;
}) {
  const url = useDraftUrl((s) => s.url);
  const channelRef = parseChannelInput(url);
  const submitKind = parseVideoId(url) ? "fetch" : parsePlaylistId(url) || channelRef ? "playlist" : url.trim() ? "search" : "idle";
  const submitLabel = submitKind === "search" ? "Search" : submitKind === "playlist" ? "Open collection" : "Fetch";
  const SubmitIcon = submitKind === "search" ? Search : submitKind === "playlist" ? Link2 : Gauge;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem("url");
    const typed = field instanceof HTMLInputElement ? field.value : props.urlRef.current;
    void props.onLookup(typed);
  }

  return (
    <form
      className="group relative mt-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-2xl bg-surface/90 p-2 border border-border shadow-lg backdrop-blur-xl focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/20 transition-all duration-200"
      onSubmit={onSubmit}
    >
      <div className="relative flex flex-1 items-center min-w-0">
        {submitKind === "fetch" || submitKind === "playlist" ? (
          <Link2 className="size-4 text-accent shrink-0 ml-3 mr-1" />
        ) : (
          <Search className="size-4 text-subtle shrink-0 ml-3 mr-1 group-focus-within:text-fg transition-colors" />
        )}
        <input
          ref={props.searchInputRef}
          name="url"
          value={url}
          onChange={(event) => props.onUrl(event.target.value)}
          placeholder="Paste a YouTube link or search..."
          aria-label="YouTube link or search"
          className="h-11 w-full bg-transparent px-2.5 text-sm sm:text-base text-fg placeholder:text-subtle/60 focus:outline-none font-sans"
          autoComplete="off"
          spellCheck={false}
        />
        {url ? (
          <button
            type="button"
            aria-label="Clear input"
            onClick={() => props.onUrl("")}
            className="flex size-7 shrink-0 items-center justify-center rounded-full text-subtle hover:text-fg hover:bg-elevated transition-colors mr-1.5 cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
      <Button
        type="submit"
        className="h-10 min-w-24 px-4 text-xs font-semibold rounded-xl sm:flex-none bg-accent text-accent-fg hover:opacity-90 transition-all shadow-sm shrink-0"
        disabled={props.status === "loading"}
      >
        {props.status === "loading" ? (
          <Loader2 className="size-3.5 animate-spin mr-1.5" />
        ) : (
          <SubmitIcon className="size-3.5 mr-1.5" />
        )}
        {props.status === "loading" ? "Working…" : submitLabel}
      </Button>
    </form>
  );
}

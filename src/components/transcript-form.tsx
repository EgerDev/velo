import { useRef } from "react";
import { AlertTriangle, FileText, Film, Link2, Loader2, Sparkles, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDuration } from "@/lib/youtube";
import { SampleChipRow } from "@/components/sample-chips";
import type { TranscriptViewProps } from "@/components/transcript-props";

export function TranscriptForm(props: TranscriptViewProps) {
  const {
    urlInput, setUrlInput, loadVideoTranscript, loading, samples, error, setError, video,
    selectedLanguage, handleLanguageChange, cues, loadingTranscript, onOpenInDownloader,
    readingMinutes, importLocalSubtitle,
  } = props;
  const subImportRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLDetailsElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);

  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void loadVideoTranscript(urlInput);
      }}
      className="group relative flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-2xl bg-surface/90 p-2 border border-border shadow-lg backdrop-blur-xl focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/20 transition-interactive duration-200"
    >
      <div className="relative flex flex-1 items-center min-w-0">
        {urlInput ? (
          <Link2 className="size-4 text-accent shrink-0 ml-3 mr-1" />
        ) : (
          <FileText className="size-4 text-subtle shrink-0 ml-3 mr-1 group-focus-within:text-fg transition-colors" />
        )}
        <input
          ref={linkRef}
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          required
          placeholder="Paste a YouTube link"
          aria-label="YouTube link for transcript"
          className="h-11 w-full bg-transparent px-2.5 text-sm sm:text-base text-fg placeholder:text-subtle focus:outline-none font-sans"
          autoComplete="off"
          spellCheck={false}
        />
        {urlInput ? (
          <button
            type="button"
            aria-label="Clear input"
            onClick={() => setUrlInput("")}
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-subtle hover:text-fg hover:bg-elevated transition-colors mr-1.5 cursor-pointer"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      <input
        ref={subImportRef}
        type="file"
        accept=".srt,.vtt,.sbv,.lrc,.txt"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void file.text().then((txt) => importLocalSubtitle(txt, file.name));
          e.target.value = "";
        }}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => subImportRef.current?.click()}
        title="Open a local .srt, .vtt, .sbv, or .lrc subtitle file offline"
        className="h-11 px-3 text-xs font-medium rounded-xl shrink-0"
      >
        <Upload className="size-3.5 mr-1" />
        Import .SRT
      </Button>
      <Button
        type="submit"
        disabled={loading}
        className="h-11 min-w-24 px-4 text-xs font-semibold rounded-xl sm:flex-none bg-accent text-accent-fg hover:opacity-90 transition-interactive shadow-sm shrink-0"
      >
        {loading ? <Loader2 className="size-3.5 animate-spin mr-1.5" /> : <Sparkles className="size-3.5 mr-1.5" />}
        {loading ? "Working…" : "Get Transcript"}
      </Button>
    </form>
  );

  return (
    <>
      {video ? (
        <div className="space-y-1">
          <h2 className="font-display text-xl leading-snug text-fg wrap-anywhere">{video.title}</h2>
          <p className="flex flex-wrap gap-x-2 text-xs text-muted">
            <span className="font-medium text-fg wrap-anywhere">{video.author}</span>
            <span>{formatDuration(video.duration)}</span>
            {cues.length > 0 && <span>{readingMinutes} min read</span>}
          </p>
          <div className="flex flex-wrap items-start justify-between gap-x-2">
            <details ref={sourceRef} key={video.id} className="min-w-32 flex-1 open:basis-full">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-muted hover:text-fg">
                Change source
              </summary>
              {form}
            </details>
            {video.url && onOpenInDownloader && (
              <Button variant="ghost" className="px-2 text-sm" onClick={() => onOpenInDownloader(video.url)}>
                <Film className="size-4 text-accent" />
                <span><span className="sr-only sm:not-sr-only">Open in Video </span>Downloader</span>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted">Search, edit or export captions from YouTube or a subtitle file.</p>
          {form}
          <SampleChipRow
            samples={samples}
            onPick={(sample) => {
              setUrlInput(sample.query);
              void loadVideoTranscript(sample.query);
            }}
          />
        </>
      )}

      {error && !cues.length ? (
        <div className="panel rise overflow-hidden border border-danger/30 bg-danger/10 p-4 sm:p-5 text-fg shadow-lg" role="alert">
          <div className="flex items-start gap-3.5">
            <div className="rounded-xl bg-danger/20 p-2 text-danger shrink-0 mt-0.5">
              <AlertTriangle className="size-5" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-sm sm:text-base text-danger">
                Transcript Extraction Issue
              </h3>
              <p className="mt-1 text-xs sm:text-sm text-muted leading-relaxed">
                {error}
              </p>
              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                {video?.captions.length && selectedLanguage ? (
                  <Button type="button" size="sm" className="min-h-11" disabled={loadingTranscript} onClick={() => handleLanguageChange(selectedLanguage)}>
                    Retry captions
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 text-xs bg-surface/80 border-border/80 hover:bg-elevated"
                  onClick={() => {
                    setError(null);
                    setUrlInput("");
                    if (sourceRef.current) sourceRef.current.open = true;
                    linkRef.current?.focus();
                  }}
                >
                  Clear Input
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-11 text-xs bg-danger/20 text-danger hover:bg-danger/30 border-0"
                  onClick={() => {
                    setUrlInput(samples[0].query);
                    void loadVideoTranscript(samples[0].query);
                  }}
                >
                  Try Lex Fridman Podcast
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

import { useMemo, useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc3,
  Download,
  ExternalLink,
  FileCode2,
  FileJson,
  FileText,
  Hash,
  Link2,
  Settings2,
  Sparkles,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import type { Chapter } from "@/lib/chapters";
import {
  analyzeEngagement,
  groupExtractedLinks,
  tokenizeDescriptionLine,
  type LinkCategory,
} from "@/lib/media-intelligence";
import { usePreferencesStore } from "@/lib/preferences-store";
import {
  audioCueSheetSidecar,
  buildArchivalBundleZip,
  chaptersVttSidecar,
  descriptionSidecar,
  infoJsonSidecar,
  logseqNoteSidecar,
  mediaServerNfoSidecar,
  obsidianNoteSidecar,
  ytdlpConfSidecar,
  type Sidecar,
} from "@/lib/sidecars";
import { downloadBlobFile, downloadTextFile } from "@/lib/download-file";
import { cn } from "@/lib/utils";
import type { ResolvedVideo } from "@/lib/youtube";

const LINK_CATEGORY_LABELS: Record<LinkCategory, string> = {
  code: "Code & Docs",
  social: "Social",
  sponsor: "Sponsors & Gear",
  media: "Media",
  other: "Other",
};

function saveSidecar(sidecar: Sidecar | null) {
  if (!sidecar) {
    toast.info("Nothing available for that sidecar.");
    return;
  }
  downloadTextFile(sidecar.content, sidecar.filename, sidecar.mimeType);
  toast.success(`Saved ${sidecar.filename}`);
}

export function VideoDescriptionPanel(props: {
  video: ResolvedVideo;
  chapters: Chapter[];
  onTimestampPick?: (seconds: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [linkCat, setLinkCat] = useState<LinkCategory | "all">("all");
  const prefs = usePreferencesStore();
  const engagement = useMemo(() => analyzeEngagement(props.video), [props.video]);
  const groupedLinks = useMemo(() => groupExtractedLinks(engagement.links), [engagement.links]);
  const activeLinks = linkCat === "all" ? engagement.links : groupedLinks[linkCat];
  const lines = useMemo(() => (props.video.description ?? "").split(/\r?\n/), [props.video.description]);
  const previewLines = expanded ? lines : lines.slice(0, 6);

  const confCodec: "auto" | "h264" | "vp9" | "av1" =
    prefs.preferredCodec === "H.264"
      ? "h264"
      : prefs.preferredCodec === "VP9"
        ? "vp9"
        : prefs.preferredCodec === "AV1"
          ? "av1"
          : "auto";
  const confQuality: "best" | "2160" | "1440" | "1080" | "720" | "480" | "audio" =
    prefs.preferredMaxQuality === "4k"
      ? "2160"
      : prefs.preferredMaxQuality === "1080p"
        ? "1080"
        : prefs.preferredMaxQuality === "720p"
          ? "720"
          : prefs.preferredMaxQuality === "480p"
            ? "480"
            : prefs.preferredMaxQuality;
  const confInput = {
    preferredCodec: confCodec,
    defaultQuality: confQuality,
    embedMetadata: prefs.defaultEmbedMetadata,
    embedChapters: prefs.defaultEmbedChapters,
    embedThumbnail: prefs.defaultEmbedThumbnail,
    removeSponsorblock: prefs.defaultRemoveSponsorblock,
  };

  function handleBundleZip() {
    const bundle = buildArchivalBundleZip(props.video, props.chapters, confInput);
    downloadBlobFile(bundle.bytes, bundle.filename, "application/zip");
    toast.success(`Saved ${bundle.filename} (${bundle.fileCount} archival files)`);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Published</p>
          <p className="mt-0.5 text-xs font-medium text-fg">
            {engagement.publishedLabel ?? "Unknown"}
            {engagement.ageLabel ? <span className="ml-1 text-subtle">({engagement.ageLabel})</span> : null}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Like ratio</p>
          <p className="mt-0.5 text-xs font-medium text-fg">
            {engagement.likeRatioPercent != null ? `${engagement.likeRatioPercent}%` : "Unavailable"}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Links found</p>
          <p className="mt-0.5 text-xs font-medium text-fg">{engagement.links.length}</p>
        </div>
        <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Hashtags</p>
          <p className="mt-0.5 text-xs font-medium text-fg">{engagement.hashtags.length}</p>
        </div>
      </div>

      {engagement.hashtags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Hash className="size-3.5 text-subtle shrink-0" />
          {engagement.hashtags.slice(0, 14).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(tag);
                toast.success(`Copied ${tag}`);
              }}
              className="rounded-full border border-border bg-elevated/60 px-2 py-0.5 font-mono text-[11px] text-muted hover:text-fg hover:border-accent/40 cursor-pointer"
            >
              {tag}
            </button>
          ))}
        </div>
      ) : null}

      <div className="rounded-xl border border-border bg-elevated/30 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Archival metadata sidecars</p>
            <span className="text-[11px] text-subtle">yt-dlp · Jellyfin/Kodi · Obsidian · Logseq · CUE</span>
          </div>
          <Button
            type="button"
            variant="default"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={handleBundleZip}
          >
            <Archive className="size-3" />
            All Sidecars (.zip)
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => saveSidecar(infoJsonSidecar(props.video, props.chapters))}
          >
            <FileJson className="size-3 text-accent" />
            .info.json
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => saveSidecar(mediaServerNfoSidecar(props.video))}
          >
            <FileCode2 className="size-3 text-accent" />
            .nfo (Kodi/Plex)
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => saveSidecar(obsidianNoteSidecar(props.video, props.chapters))}
          >
            <Sparkles className="size-3 text-accent" />
            Obsidian .md
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => saveSidecar(logseqNoteSidecar(props.video, props.chapters))}
          >
            <FileText className="size-3 text-accent" />
            Logseq .md
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => saveSidecar(ytdlpConfSidecar(confInput))}
          >
            <Settings2 className="size-3" />
            yt-dlp.conf
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            disabled={!props.video.description}
            onClick={() => saveSidecar(descriptionSidecar(props.video.title, props.video.description))}
          >
            <FileText className="size-3" />
            .description.txt
          </Button>
          {props.chapters.length > 0 ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[11px]"
                onClick={() => saveSidecar(chaptersVttSidecar(props.video.title, props.chapters))}
              >
                <Download className="size-3" />
                .chapters.vtt
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[11px]"
                onClick={() => saveSidecar(audioCueSheetSidecar(props.video, props.chapters))}
              >
                <Disc3 className="size-3" />
                Audio .cue
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {props.video.description ? (
        <div className="rounded-xl border border-border bg-elevated/30 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">
              Description (click timestamps to jump to Trimmer)
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] text-muted hover:text-fg"
              onClick={() => {
                void navigator.clipboard.writeText(props.video.description ?? "");
                toast.success("Description copied.");
              }}
            >
              <Copy className="size-3 mr-1" />
              Copy
            </Button>
          </div>
          <div className="space-y-1 text-xs leading-relaxed text-muted whitespace-pre-wrap break-words">
            {previewLines.map((line, i) => {
              const tokens = tokenizeDescriptionLine(line, props.video.duration);
              return (
                <p key={i} className="min-h-[1em]">
                  {tokens.map((tok, j) => {
                    if (tok.kind === "text") return <span key={j}>{tok.value}</span>;
                    if (tok.kind === "timestamp") {
                      return (
                        <button
                          key={j}
                          type="button"
                          onClick={() => props.onTimestampPick?.(tok.seconds)}
                          className="mx-0.5 inline rounded bg-accent/15 px-1 py-0.5 font-mono text-[11px] text-accent hover:bg-accent/25 cursor-pointer"
                          title={`Set trimmer start to ${tok.raw}`}
                        >
                          {tok.raw}
                        </button>
                      );
                    }
                    if (tok.kind === "url") {
                      return (
                        <a
                          key={j}
                          href={tok.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent underline decoration-accent/40 hover:decoration-accent"
                        >
                          {tok.url}
                        </a>
                      );
                    }
                    return (
                      <span key={j} className="text-fg/90 font-medium">
                        {tok.tag}
                      </span>
                    );
                  })}
                </p>
              );
            })}
          </div>
          {lines.length > 6 ? (
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline cursor-pointer"
            >
              {expanded ? (
                <>
                  <ChevronUp className="size-3.5" /> Show less
                </>
              ) : (
                <>
                  <ChevronDown className="size-3.5" /> Show full description ({lines.length} lines)
                </>
              )}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted">No description returned for this video.</p>
      )}

      {engagement.links.length > 0 ? (
        <div className="rounded-xl border border-border bg-elevated/30 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
              <Link2 className="size-3" />
              Extracted links ({activeLinks.length}/{engagement.links.length})
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] text-muted hover:text-fg"
              disabled={activeLinks.length === 0}
              onClick={() => {
                void navigator.clipboard.writeText(activeLinks.map((l) => l.url).join("\n"));
                toast.success(`Copied ${activeLinks.length} link${activeLinks.length === 1 ? "" : "s"}.`);
              }}
            >
              <Copy className="size-3 mr-1" />
              Copy {linkCat === "all" ? "all" : LINK_CATEGORY_LABELS[linkCat]}
            </Button>
          </div>
          <div className="flex flex-wrap gap-1 text-[10px]">
            <button
              type="button"
              onClick={() => setLinkCat("all")}
              className={cn(
                "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                linkCat === "all"
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : "border-border bg-surface text-muted hover:text-fg",
              )}
            >
              All ({engagement.links.length})
            </button>
            {(Object.keys(LINK_CATEGORY_LABELS) as LinkCategory[])
              .filter((cat) => groupedLinks[cat].length > 0)
              .map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setLinkCat(cat)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                    linkCat === cat
                      ? "border-accent/50 bg-accent/15 text-accent"
                      : "border-border bg-surface text-muted hover:text-fg",
                  )}
                >
                  {LINK_CATEGORY_LABELS[cat]} ({groupedLinks[cat].length})
                </button>
              ))}
          </div>
          <ul className="space-y-1 max-h-44 overflow-y-auto">
            {activeLinks.map((link) => (
              <li
                key={link.url}
                className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-elevated/60"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {link.category ? (
                    <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[9px] uppercase text-subtle">
                      {link.category}
                    </span>
                  ) : null}
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate text-fg hover:text-accent"
                  >
                    {link.label}
                  </a>
                </div>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${link.host}`}
                  className="shrink-0 text-subtle hover:text-fg"
                >
                  <ExternalLink className="size-3" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

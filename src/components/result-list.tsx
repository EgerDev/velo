import { useMemo, useState } from "react";
import {
  Bell,
  CheckSquare,
  Copy,
  Download,
  FileText,
  LayoutGrid,
  Link2,
  List,
  ListPlus,
  Search,
  Square,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { downloadTextFile } from "@/lib/download-file";
import {
  analyzeResultList,
  exportResultsAs,
  extractResultChannels,
  filterAndSortResults,
  isLikelyShortHit,
  type ResultDurationFilter,
  type ResultExportFormat,
  type ResultSortOrder,
} from "@/lib/result-filter";
import { buildVeloDeepLink } from "@/lib/url-tools";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/youtube";
import type { SearchHit } from "@/lib/youtube";

type ResultListProps = {
  title: string;
  subtitle?: string;
  items: SearchHit[];
  onPick: (item: SearchHit) => void;
  onQueueIds?: (videoIds: string[]) => void;
  onOpenTranscript?: (videoUrl: string) => void;
  onWatchChannel?: (channelUrl: string, author?: string) => void;
};

const DURATION_BUCKETS: { id: ResultDurationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "short", label: "Short <3m" },
  { id: "medium", label: "3–20m" },
  { id: "long", label: "20m+" },
];

export function ResultList({
  title,
  subtitle,
  items,
  onPick,
  onQueueIds,
  onOpenTranscript,
  onWatchChannel,
}: ResultListProps) {
  const [query, setQuery] = useState("");
  const [duration, setDuration] = useState<ResultDurationFilter>("all");
  const [sort, setSort] = useState<ResultSortOrder>("default");
  const [hideShorts, setHideShorts] = useState(false);
  const [channel, setChannel] = useState("");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [showExport, setShowExport] = useState(false);

  const channels = useMemo(() => extractResultChannels(items), [items]);
  const visible = useMemo(
    () => filterAndSortResults(items, { query, duration, sort, hideShorts, channel }),
    [items, query, duration, sort, hideShorts, channel],
  );
  const stats = useMemo(() => analyzeResultList(visible), [visible]);

  const activeSelected = useMemo(
    () => visible.filter((item) => selectedIds.has(item.id)),
    [visible, selectedIds],
  );
  const targetItems = activeSelected.length > 0 ? activeSelected : visible;

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedIds(new Set(visible.map((v) => v.id)));
  }

  function invertVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of visible) {
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  }

  async function copyResults(content: string, message: string) {
    try {
      await navigator.clipboard.writeText(content);
      toast.success(message);
      setShowExport(false);
    } catch {
      toast.error("Couldn’t copy. Export the full list as a file instead.");
    }
  }

  function handleExport(format: ResultExportFormat) {
    if (targetItems.length === 0) return;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "velo-results";
    const out = exportResultsAs(targetItems, format, title);
    if (format === "urls") {
      return copyResults(out.content, `Copied ${targetItems.length} URL${targetItems.length === 1 ? "" : "s"}.`);
    } else {
      downloadTextFile(out.content, `${slug}.${out.ext}`, out.mime);
      toast.success(`Exported ${targetItems.length} items as .${out.ext}`);
    }
    setShowExport(false);
  }

  function handleCopyBatchLink() {
    if (targetItems.length === 0) return;
    const origin = typeof window !== "undefined" ? window.location.origin : "https://velo.local";
    const link = buildVeloDeepLink({
      origin,
      tab: "bulk",
      batchIds: targetItems.map((i) => i.id),
    });
    void copyResults(link, `Copied a batch link with ${Math.min(50, targetItems.length)} of ${targetItems.length} videos.`);
  }

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl tracking-[var(--tracking-display)] text-fg">{title}</h2>
          {subtitle ? <p className="mt-1 text-sm text-muted">{subtitle}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {visible.length > 0 ? (
            <div className="relative">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                aria-expanded={showExport}
                onClick={() => setShowExport((v) => !v)}
              >
                <Download className="size-3.5" />
                Export{activeSelected.length > 0 ? ` (${activeSelected.length})` : ""}
              </Button>
              {showExport ? (
                <div className="absolute right-0 z-20 mt-1.5 w-48 rounded-xl border border-border bg-surface p-1.5 shadow-xl text-xs space-y-0.5">
                  <button
                    type="button"
                    onClick={() => handleExport("m3u8")}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg hover:bg-elevated cursor-pointer"
                  >
                    <Download className="size-3 text-accent" /> Playlist (.m3u8)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport("csv")}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg hover:bg-elevated cursor-pointer"
                  >
                    <Download className="size-3 text-accent" /> Spreadsheet (.csv)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport("markdown")}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg hover:bg-elevated cursor-pointer"
                  >
                    <Download className="size-3 text-accent" /> Markdown (.md)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport("urls")}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg hover:bg-elevated cursor-pointer"
                  >
                    <Copy className="size-3 text-muted" /> Copy all {targetItems.length} URLs
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyBatchLink}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg hover:bg-elevated cursor-pointer"
                  >
                    <Link2 className="size-3 text-muted" /> Copy Velo Batch Link ({Math.min(50, targetItems.length)} of {targetItems.length})
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {onQueueIds && visible.length > 0 ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => onQueueIds(targetItems.map((item) => item.id))}
            >
              <ListPlus className="size-3.5 text-accent" />
              {activeSelected.length > 0
                ? `Queue ${activeSelected.length} selected`
                : `Queue ${visible.length} in Bulk`}
            </Button>
          ) : null}
        </div>
      </div>

      {items.length > 1 ? (
        <div className="mt-4 space-y-2.5 rounded-xl border border-border bg-surface/70 p-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter results by title, channel, or ID…"
                aria-label="Filter results"
                className="h-8 w-full rounded-lg border border-border bg-elevated pl-8 pr-7 text-xs text-fg placeholder:text-subtle focus:outline-none focus:ring-1 focus:ring-accent"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear result filter"
                  onClick={() => setQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-subtle hover:text-fg cursor-pointer"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {DURATION_BUCKETS.map((bucket) => (
                <button
                  key={bucket.id}
                  type="button"
                  onClick={() => setDuration(bucket.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer",
                    duration === bucket.id
                      ? "border-accent/40 bg-accent/15 text-accent"
                      : "border-border bg-elevated/60 text-muted hover:text-fg",
                  )}
                >
                  {bucket.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setHideShorts((v) => !v)}
                aria-pressed={hideShorts}
                className={cn(
                  "rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer",
                  hideShorts
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-border bg-elevated/60 text-muted hover:text-fg",
                )}
              >
                Hide Shorts
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {channels.length > 1 ? (
                <select
                  aria-label="Filter by channel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  className="h-7 max-w-[190px] rounded-lg border border-border bg-elevated px-2 text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="">All channels ({channels.length})</option>
                  {channels.map((ch) => (
                    <option key={ch.author} value={ch.author}>
                      {ch.author} ({ch.count})
                    </option>
                  ))}
                </select>
              ) : null}

              <select
                aria-label="Sort results"
                value={sort}
                onChange={(event) => setSort(event.target.value as ResultSortOrder)}
                className="h-7 rounded-lg border border-border bg-elevated px-2 text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="default">Original order</option>
                <option value="shortest">Shortest first</option>
                <option value="longest">Longest first</option>
                <option value="title">Title A–Z</option>
              </select>

              <span className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated/60 px-2 py-1">
                <button
                  type="button"
                  onClick={selectAllVisible}
                  className="text-muted hover:text-fg cursor-pointer"
                >
                  Select all
                </button>
                <span className="text-border">·</span>
                <button
                  type="button"
                  onClick={invertVisible}
                  className="text-muted hover:text-fg cursor-pointer"
                >
                  Invert
                </button>
                {selectedIds.size > 0 ? (
                  <>
                    <span className="text-border">·</span>
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      Clear ({activeSelected.length})
                    </button>
                  </>
                ) : null}
              </span>
            </div>

            <div className="flex items-center gap-1" role="group" aria-label="Result view mode">
              <button
                type="button"
                onClick={() => setLayout("list")}
                aria-pressed={layout === "list"}
                aria-label="List view"
                className={cn(
                  "rounded-md border p-1.5 cursor-pointer",
                  layout === "list"
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-border bg-elevated/60 text-muted hover:text-fg",
                )}
              >
                <List className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setLayout("grid")}
                aria-pressed={layout === "grid"}
                aria-label="Grid view"
                className={cn(
                  "rounded-md border p-1.5 cursor-pointer",
                  layout === "grid"
                    ? "border-accent/40 bg-accent/15 text-accent"
                    : "border-border bg-elevated/60 text-muted hover:text-fg",
                )}
              >
                <LayoutGrid className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {items.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-subtle">
          <span>
            Showing {stats.count} of {items.length}
          </span>
          {stats.totalDurationSec > 0 ? (
            <span>· {formatDuration(stats.totalDurationSec)} total</span>
          ) : null}
          {stats.avgDurationSec != null ? (
            <span>· avg {formatDuration(stats.avgDurationSec)}</span>
          ) : null}
          {stats.shortsCount > 0 ? <span>· {stats.shortsCount} Shorts</span> : null}
          {stats.topChannels.length > 1 ? (
            <span>
              · top:{" "}
              {stats.topChannels
                .slice(0, 3)
                .map((c) => `${c.author} (${c.count})`)
                .join(", ")}
            </span>
          ) : null}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <p className="mt-6 text-sm text-muted">No videos match that filter.</p>
      ) : layout === "grid" ? (
        <ul className="stagger mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((item) => {
            const checked = selectedIds.has(item.id);
            const short = isLikelyShortHit(item);
            return (
              <li
                key={item.id}
                className={cn(
                  "lift glass flex flex-col overflow-hidden rounded-xl border transition-colors",
                  checked ? "border-accent/60 bg-accent/5" : "border-transparent",
                )}
              >
                <div className="relative aspect-video w-full bg-elevated">
                  <button
                    type="button"
                    onClick={() => onPick(item)}
                    aria-label={`Open ${item.title}`}
                    className="block size-full text-left cursor-pointer"
                  >
                    <img
                      src={item.thumbnail}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleOne(item.id)}
                    aria-label={checked ? `Deselect ${item.title}` : `Select ${item.title}`}
                    className="absolute left-2 top-2 rounded-md bg-bg/85 p-1 text-fg hover:text-accent cursor-pointer"
                  >
                    {checked ? <CheckSquare className="size-4 text-accent" /> : <Square className="size-4 text-muted" />}
                  </button>
                  {item.duration != null ? (
                    <span className="absolute bottom-1.5 right-1.5 rounded-xs bg-bg/85 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-fg">
                      {short ? "SHORT · " : ""}
                      {formatDuration(item.duration)}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-1 flex-col justify-between p-3 gap-2">
                  <button type="button" onClick={() => onPick(item)} className="text-left cursor-pointer">
                    <span className="line-clamp-2 text-sm font-medium leading-snug text-fg">{item.title}</span>
                    <span className="mt-1 block truncate text-xs text-muted">{item.author}</span>
                    <span className="mt-0.5 block truncate text-[11px] text-subtle">
                      {[item.views, item.published].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                  <div className="flex items-center justify-end gap-1 border-t border-border/50 pt-2">
                    {onOpenTranscript ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px] text-muted hover:text-accent"
                        aria-label={`Open transcript for ${item.title}`}
                        title="Open in Transcript Studio"
                        onClick={() => onOpenTranscript(`https://www.youtube.com/watch?v=${item.id}`)}
                      >
                        <FileText className="size-3" />
                      </Button>
                    ) : null}
                    {onWatchChannel && item.author ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px] text-muted hover:text-accent"
                        aria-label={`Watch channel ${item.author}`}
                        title={`Watch ${item.author}`}
                        onClick={() => onWatchChannel(`https://www.youtube.com/watch?v=${item.id}`, item.author)}
                      >
                        <Bell className="size-3" />
                      </Button>
                    ) : null}
                    {onQueueIds ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px] text-muted hover:text-accent"
                        aria-label={`Add ${item.title} to bulk queue`}
                        title="Send to Bulk Queue"
                        onClick={() => onQueueIds([item.id])}
                      >
                        <ListPlus className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <ul className="stagger mt-4 grid grid-cols-1 gap-2">
          {visible.map((item) => {
            const checked = selectedIds.has(item.id);
            const short = isLikelyShortHit(item);
            return (
              <li
                key={item.id}
                className={cn(
                  "lift glass flex items-center gap-2 rounded-xl border p-2 transition-colors",
                  checked ? "border-accent/50 bg-accent/5" : "border-transparent",
                )}
              >
                <button
                  type="button"
                  onClick={() => toggleOne(item.id)}
                  aria-label={checked ? `Deselect ${item.title}` : `Select ${item.title}`}
                  className="shrink-0 rounded-md p-1 text-muted hover:text-accent cursor-pointer"
                >
                  {checked ? <CheckSquare className="size-4 text-accent" /> : <Square className="size-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => onPick(item)}
                  className="flex min-w-0 flex-1 gap-3 text-left cursor-pointer"
                >
                  <span className="relative size-20 shrink-0 overflow-hidden rounded-md bg-elevated sm:aspect-video sm:h-24 sm:w-auto sm:min-w-40">
                    <img
                      src={item.thumbnail}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                    {item.duration != null ? (
                      <span className="absolute bottom-1.5 right-1.5 rounded-xs bg-bg/85 px-1.5 py-0.5 font-mono text-xs tabular-nums text-fg">
                        {short ? "SHORT · " : ""}
                        {formatDuration(item.duration)}
                      </span>
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1 py-1">
                    <span className="block text-sm font-medium leading-snug text-fg text-balance">{item.title}</span>
                    <span className="mt-1 block truncate text-xs text-muted">{item.author}</span>
                    <span className="mt-1 block truncate text-xs text-subtle">
                      {[item.views, item.published].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 flex-col sm:flex-row items-center gap-0.5">
                  {onOpenTranscript ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs text-muted hover:text-accent"
                      aria-label={`Open transcript for ${item.title}`}
                      title="Open in Transcript Studio"
                      onClick={() => onOpenTranscript(`https://www.youtube.com/watch?v=${item.id}`)}
                    >
                      <FileText className="size-3.5" />
                    </Button>
                  ) : null}
                  {onWatchChannel && item.author ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs text-muted hover:text-accent"
                      aria-label={`Watch channel ${item.author}`}
                      title={`Watch ${item.author}`}
                      onClick={() => onWatchChannel(`https://www.youtube.com/watch?v=${item.id}`, item.author)}
                    >
                      <Bell className="size-3.5" />
                    </Button>
                  ) : null}
                  {onQueueIds ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs text-muted hover:text-accent"
                      aria-label={`Add ${item.title} to bulk queue`}
                      title="Send to Bulk Queue"
                      onClick={() => onQueueIds([item.id])}
                    >
                      <ListPlus className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

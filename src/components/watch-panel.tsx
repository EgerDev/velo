import { ConfirmAction } from "@/components/ui/confirm-action";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  CheckCheck,
  Clock,
  Download,
  EyeOff,
  LayoutGrid,
  List,
  ListPlus,
  Loader2,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { youtubeWatchUrl } from "@/lib/youtube";
import { downloadTextFile } from "@/lib/download-file";
import { createWatchRefresh, type FeedState } from "@/lib/watch-refresh";
import { newSince, type ChannelFeed, type FeedVideo } from "@/lib/watch-feed";
import { workspaceScope } from "@/lib/workspace-owner";
import { useWatchStore, type WatchAutoRefreshMinutes, type WatchedChannel } from "@/lib/watch-store";
import {
  buildUnifiedTimeline,
  computeChannelCadence,
  exportTimelineJsonFeed,
  exportTimelineMarkdown,
  exportWatchOpml,
  normalizeChannelTags,
  parseNewPipeOrFreeTubeSubscriptions,
  parseTakeoutSubscriptionsCsv,
  parseWatchOpml,
} from "@/lib/watch-tools";

type WatchPanelProps = {
  onSelectVideo?: (url: string) => void;
  onQueueIds?: (videoIds: string[]) => void;
};

async function fetchFeed(params: string, signal?: AbortSignal): Promise<ChannelFeed> {
  const response = await fetch(`/api/feed?${params}`, { signal, headers: { accept: "application/json" } });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error ?? `Feed error ${response.status}`);
  return body as ChannelFeed;
}

function timeAgo(ms: number): string {
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

export function WatchPanel({ onSelectVideo, onQueueIds }: WatchPanelProps) {
  const channels = useWatchStore((s) => s.channels);
  const add = useWatchStore((s) => s.add);
  const addMany = useWatchStore((s) => s.addMany);
  const remove = useWatchStore((s) => s.remove);
  const markSeen = useWatchStore((s) => s.markSeen);
  const markAllSeen = useWatchStore((s) => s.markAllSeen);
  const setTags = useWatchStore((s) => s.setTags);
  const toggleMute = useWatchStore((s) => s.toggleMute);
  const togglePin = useWatchStore((s) => s.togglePin);
  const setNote = useWatchStore((s) => s.setNote);
  const keywordAlerts = useWatchStore((s) => s.keywordAlerts);
  const setKeywordAlerts = useWatchStore((s) => s.setKeywordAlerts);
  const dismissedVideoIds = useWatchStore((s) => s.dismissedVideoIds);
  const dismissVideo = useWatchStore((s) => s.dismissVideo);
  const clearDismissed = useWatchStore((s) => s.clearDismissed);
  const autoRefreshMinutes = useWatchStore((s) => s.autoRefreshMinutes);
  const setAutoRefreshMinutes = useWatchStore((s) => s.setAutoRefreshMinutes);
  const notificationsEnabled = useWatchStore((s) => s.notificationsEnabled);
  const setNotificationsEnabled = useWatchStore((s) => s.setNotificationsEnabled);

  const [input, setInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [viewMode, setViewMode] = useState<"timeline" | "channels">("timeline");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [onlyNew, setOnlyNew] = useState(false);
  const [hideShorts, setHideShorts] = useState(false);
  const [alertInput, setAlertInput] = useState("");
  const [query, setQuery] = useState("");
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [tagsDraft, setTagsDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [feeds, setFeeds] = useState<Record<string, FeedState>>({});
  const [refreshingAll, setRefreshingAll] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);

  const [loader] = useState(() => createWatchRefresh(
    async (id, signal) => (await fetchFeed(`channelId=${encodeURIComponent(id)}`, signal)).videos,
    setFeeds,
  ));
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      loader.clear();
    };
  }, [loader]);
  useEffect(() => {
    loader.sync(channels.map((ch) => ch.channelId));
  }, [channels, loader]);

  const refreshAll = useCallback(async (notifyNew = false) => {
    const scope = workspaceScope();
    const ids = useWatchStore.getState().channels.map((ch) => ch.channelId);
    if (!ids.length) return;
    setRefreshingAll(true);
    try {
      const results = await loader.refreshAll(ids);
      if (!mounted.current || scope !== workspaceScope() || !notifyNew ||
          typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const ready: Record<string, FeedVideo[]> = {};
      for (const id of ids) {
        if (results[id]?.status === "ready") ready[id] = results[id].videos;
      }
      await useWatchStore.getState().notifyUploads(ready, (count) => {
        new Notification("Velo Channel Watch", {
          body: `${count} new upload${count === 1 ? "" : "s"} across your watched channels.`,
        });
      }, () => mounted.current);
    } catch {
      toast.error("Couldn’t deliver or save channel alerts.");
    } finally {
      if (mounted.current && scope === workspaceScope()) setRefreshingAll(false);
    }
  }, [loader]);

  // Opt-in auto-refresh polling timer. A hidden tab with notifications off has
  // nobody to show the result to, so it skips and catches up when it is shown.
  const missedRefresh = useRef(false);
  useEffect(() => {
    if (!autoRefreshMinutes || !channels.length) return;
    const id = window.setInterval(() => {
      if (document.hidden && !notificationsEnabled) missedRefresh.current = true;
      else void refreshAll(true);
    }, autoRefreshMinutes * 60_000);
    const onVisible = () => {
      if (document.hidden || !missedRefresh.current) return;
      missedRefresh.current = false;
      void refreshAll(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [autoRefreshMinutes, channels.length, notificationsEnabled, refreshAll]);

  const videosByChannel = useMemo(() => {
    const map: Record<string, FeedVideo[]> = {};
    for (const [id, st] of Object.entries(feeds)) {
      map[id] = st.videos;
    }
    return map;
  }, [feeds]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const ch of channels) {
      for (const t of ch.tags ?? []) set.add(t);
    }
    return [...set].sort();
  }, [channels]);

  const filteredChannels = useMemo(() => {
    const base = selectedTag ? channels.filter((c) => (c.tags ?? []).includes(selectedTag)) : channels;
    return [...base].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }, [channels, selectedTag]);

  const dismissedSet = useMemo(() => new Set(dismissedVideoIds), [dismissedVideoIds]);

  const timeline = useMemo(
    () =>
      buildUnifiedTimeline(channels, videosByChannel, {
        tag: selectedTag,
        viewMode,
        onlyNew,
        query,
        hideShorts,
        keywordAlerts,
        dismissedVideoIds: dismissedSet,
      }),
    [channels, videosByChannel, selectedTag, viewMode, onlyNew, query, hideShorts, keywordAlerts, dismissedSet],
  );

  const allNewIds = useMemo(
    () => [...new Set(timeline.filter((v) => v.isNew).map((v) => v.id))],
    [timeline],
  );

  const failedChannels = filteredChannels.filter((ch) => !ch.muted && feeds[ch.channelId]?.status === "error");

  async function addChannel(raw: string) {
    const value = raw.trim();
    if (!value || adding) return;
    const scope = workspaceScope();
    setAdding(true);
    try {
      const feed = await fetchFeed(`channel=${encodeURIComponent(value)}`);
      if (scope !== workspaceScope()) return;
      if (!feed.channelId) throw new Error("Couldn’t resolve that channel.");
      if (channels.some((c) => c.channelId === feed.channelId)) {
        toast.message("Already watching that channel.");
      } else {
        add({
          channelId: feed.channelId,
          title: feed.channelTitle ?? "Channel",
          lastSeenMs: feed.videos[0]?.publishedMs ?? Date.now(),
        });
        loader.seed(feed.channelId, feed.videos);
        toast.success(`Watching ${feed.channelTitle ?? "channel"}`);
      }
      setInput("");
    } catch (err) {
      if (scope === workspaceScope()) toast.error(err instanceof Error ? err.message : "Couldn’t add that channel.");
    } finally {
      setAdding(false);
    }
  }

  async function handleImportSubscriptions(file: File) {
    const scope = workspaceScope();
    const text = await file.text();
    if (scope !== workspaceScope()) return;
    const lower = file.name.toLowerCase();
    const isXml = lower.endsWith(".opml") || lower.endsWith(".xml") || /<opml/i.test(text);
    const isJsonLike = lower.endsWith(".json") || lower.endsWith(".db") || /^\s*[{[]/.test(text);
    const parsed = isXml
      ? parseWatchOpml(text)
      : isJsonLike
        ? parseNewPipeOrFreeTubeSubscriptions(text)
        : parseTakeoutSubscriptionsCsv(text);
    if (!parsed.length) {
      toast.error("No YouTube channel IDs found in that OPML, Takeout CSV, NewPipe JSON, or FreeTube DB file.");
      return;
    }
    const addedCount = addMany(parsed);
    toast.success(
      addedCount > 0
        ? `Imported ${addedCount} channel${addedCount === 1 ? "" : "s"} (${parsed.length - addedCount} already watched).`
        : "All channels in that file are already in your watch list.",
    );
  }

  async function toggleNotifications() {
    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      toast.info("Channel upload notifications disabled.");
      return;
    }
    if (typeof Notification === "undefined") {
      toast.error("Browser notifications are not supported here.");
      return;
    }
    const scope = workspaceScope();
    const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (scope !== workspaceScope()) return;
    if (perm !== "granted") {
      toast.error("Notification permission denied.");
      return;
    }
    setNotificationsEnabled(true);
    toast.success("Upload notifications enabled for auto-refresh checks.");
  }

  function handleMarkAllSeen() {
    const newestByChannel: Record<string, number> = {};
    for (const ch of channels) {
      const vids = videosByChannel[ch.channelId] ?? [];
      if (vids.length) newestByChannel[ch.channelId] = vids[0].publishedMs;
    }
    markAllSeen(newestByChannel);
    toast.success("Marked loaded uploads as seen.");
  }

  return (
    <div className="space-y-4">
      <div className="panel p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl tracking-[var(--tracking-tight)] text-fg">Channel watch</h2>
            <p className="mt-1 text-sm text-muted">
              Track channels, browse a unified chronological timeline, tag feeds, import OPML or Google Takeout CSV, and queue new uploads directly to Bulk.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={importFileRef}
              type="file"
              accept=".opml,.xml,.csv,.json,.db"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportSubscriptions(f);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => importFileRef.current?.click()}
            >
              <Upload className="size-3.5" />
              Import OPML / CSV / NewPipe / FreeTube
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={filteredChannels.length === 0}
              onClick={() => {
                const suffix = selectedTag ? `-${selectedTag}` : "";
                downloadTextFile(
                  exportWatchOpml(channels, { tag: selectedTag }),
                  `velo-subscriptions${suffix}.opml`,
                  "text/xml;charset=utf-8",
                );
                toast.success(
                  selectedTag
                    ? `Exported OPML for #${selectedTag} (${filteredChannels.length} channels)`
                    : "Exported velo-subscriptions.opml",
                );
              }}
            >
              <Download className="size-3.5" />
              {selectedTag ? `OPML (#${selectedTag})` : "OPML"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={timeline.length === 0}
              onClick={() => {
                downloadTextFile(exportTimelineMarkdown(timeline), "velo-watch-digest.md", "text/markdown;charset=utf-8");
                toast.success("Exported Markdown Watch Digest");
              }}
            >
              Digest .MD
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={timeline.length === 0}
              onClick={() => {
                downloadTextFile(exportTimelineJsonFeed(timeline), "velo-watch-feed.json", "application/feed+json;charset=utf-8");
                toast.success("Exported JSON Feed 1.1");
              }}
            >
              JSON Feed
            </Button>
          </div>
        </div>

        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void addChannel(input);
          }}
        >
          <div className="relative flex flex-1 items-center rounded-xl border border-border bg-surface/90 focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/20 transition-interactive">
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="youtube.com/@channel or UC…"
              aria-label="Channel URL, handle, or id"
              className="h-11 w-full bg-transparent px-3.5 text-sm text-fg placeholder:text-subtle focus:outline-none"
              autoComplete="off"
              spellCheck={false}
            />
            {input ? (
              <button
                type="button"
                aria-label="Clear"
                onClick={() => setInput("")}
                className="mr-1.5 flex size-7 items-center justify-center rounded-full text-subtle hover:bg-elevated hover:text-fg cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
          <Button type="submit" className="h-11 px-4 font-semibold shrink-0" disabled={adding || !input.trim()}>
            {adding ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <Plus className="size-4 mr-1.5" />}
            {adding ? "Adding…" : "Watch"}
          </Button>
        </form>

        {/* Controls Bar: View switch, Refresh All, Mark All Seen, Queue New, Auto-Refresh, Notifications */}
        {channels.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded-lg border border-border bg-elevated/60 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode("timeline")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs cursor-pointer",
                    viewMode === "timeline" ? "bg-accent text-accent-fg font-medium" : "text-muted hover:text-fg",
                  )}
                >
                  <List className="size-3.5" />
                  Timeline
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("channels")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs cursor-pointer",
                    viewMode === "channels" ? "bg-accent text-accent-fg font-medium" : "text-muted hover:text-fg",
                  )}
                >
                  <LayoutGrid className="size-3.5" />
                  Channels ({channels.length})
                </button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 text-xs"
                disabled={refreshingAll}
                onClick={() => void refreshAll(false)}
              >
                <RefreshCw className={cn("size-3.5", refreshingAll && "animate-spin")} />
                Refresh All
              </Button>

              {allNewIds.length > 0 ? (
                <>
                  {onQueueIds ? (
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 gap-1 text-xs"
                      onClick={() => {
                        onQueueIds(allNewIds);
                      }}
                    >
                      <ListPlus className="size-3.5" />
                      Queue {allNewIds.length} new to Bulk
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 text-xs text-muted hover:text-fg"
                    onClick={handleMarkAllSeen}
                  >
                    <CheckCheck className="size-3.5" />
                    Mark All Seen
                  </Button>
                </>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-muted">
                <Clock className="size-3 text-subtle" />
                Auto-refresh
                <select
                  aria-label="Auto-refresh interval"
                  value={autoRefreshMinutes}
                  onChange={(e) => setAutoRefreshMinutes(Number(e.target.value) as WatchAutoRefreshMinutes)}
                  className="h-7 rounded border border-border bg-elevated px-1.5 text-[11px] text-fg"
                >
                  <option value={0}>Off</option>
                  <option value={15}>15m</option>
                  <option value={30}>30m</option>
                  <option value={60}>60m</option>
                </select>
              </label>
              <button
                type="button"
                onClick={() => void toggleNotifications()}
                aria-pressed={notificationsEnabled}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] cursor-pointer",
                  notificationsEnabled
                    ? "border-accent/50 bg-accent/15 text-accent"
                    : "border-border bg-elevated text-muted hover:text-fg",
                )}
              >
                {notificationsEnabled ? <Bell className="size-3" /> : <BellOff className="size-3" />}
                Alerts {notificationsEnabled ? "On" : "Off"}
              </button>
            </div>
          </div>
        ) : null}

        {channels.length > 0 && (
          <p className="text-[11px] text-muted">
            Keep Channel watch open for auto-refresh and alerts. Muted channels and dismissed uploads are excluded from the timeline, new upload queues and alerts.
          </p>
        )}

        {/* Tag Filter Chips + Timeline Search */}
        {channels.length > 0 && (allTags.length > 0 || viewMode === "timeline") ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {allTags.length > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedTag(null)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 font-mono text-[10px] cursor-pointer",
                      !selectedTag ? "border-accent/50 bg-accent/15 text-accent" : "border-border bg-surface text-muted",
                    )}
                  >
                    All tags
                  </button>
                  {allTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSelectedTag(selectedTag === t ? null : t)}
                      className={cn(
                        "rounded-full border px-2.5 py-0.5 font-mono text-[10px] cursor-pointer",
                        selectedTag === t ? "border-accent/50 bg-accent/15 text-accent" : "border-border bg-surface text-muted hover:text-fg",
                      )}
                    >
                      #{t}
                    </button>
                  ))}
                </>
              ) : null}
            </div>

            {viewMode === "timeline" ? (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyNew}
                    onChange={(e) => setOnlyNew(e.target.checked)}
                    className="rounded border-border text-accent"
                  />
                  New only
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideShorts}
                    onChange={(e) => setHideShorts(e.target.checked)}
                    className="rounded border-border text-accent"
                  />
                  Hide #shorts
                </label>
                <div className="relative">
                  <Search className="absolute left-2 top-2 size-3 text-subtle" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter timeline…"
                    aria-label="Filter timeline"
                    className="h-7 w-40 rounded-lg border border-border bg-surface pl-7 pr-2 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Keyword Highlight Alerts Bar */}
        {channels.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 text-[11px]">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">Keyword alerts:</span>
            {keywordAlerts.map((kw) => (
              <span
                key={kw}
                className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/15 px-2 py-0.5 font-mono text-[10px] text-accent"
              >
                {kw}
                <button
                  type="button"
                  onClick={() => setKeywordAlerts(keywordAlerts.filter((k) => k !== kw))}
                  aria-label={`Remove alert ${kw}`}
                  className="hover:text-fg cursor-pointer"
                >
                  <X className="size-2.5" />
                </button>
              </span>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!alertInput.trim()) return;
                setKeywordAlerts([...keywordAlerts, alertInput]);
                setAlertInput("");
              }}
              className="inline-flex items-center gap-1"
            >
              <input
                type="text"
                value={alertInput}
                onChange={(e) => setAlertInput(e.target.value)}
                placeholder="+ highlight keyword…"
                aria-label="Add keyword highlight alert"
                className="h-6 w-36 rounded border border-border bg-surface px-2 text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </form>
            {dismissedVideoIds.length > 0 ? (
              <button
                type="button"
                onClick={clearDismissed}
                className="ml-auto text-[10px] text-subtle hover:text-fg cursor-pointer"
              >
                Restore {dismissedVideoIds.length} dismissed
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {channels.length === 0 ? (
        <div className="panel px-5 py-8">
          <p className="font-display text-xl tracking-[var(--tracking-tight)] text-fg">No channels yet</p>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
            Add a channel above or import your OPML / Google Takeout subscriptions.csv file. New uploads since your last visit get highlighted and can be queued straight to Bulk.
          </p>
        </div>
      ) : viewMode === "timeline" ? (
        <div className="rounded-xl border border-border bg-surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-border bg-elevated/40 px-3.5 py-2 text-xs text-muted">
            <span>
              Unified timeline · {timeline.length} video{timeline.length === 1 ? "" : "s"}
            </span>
            {allNewIds.length > 0 ? <span className="font-mono text-accent">{allNewIds.length} new</span> : null}
          </div>
          {failedChannels.length > 0 && (
            <p role="status" className="border-b border-border px-3.5 py-2 text-xs text-warn">
              Refresh failed for {failedChannels.map((ch) => ch.title).join(", ")}. Showing previous uploads where available.
            </p>
          )}
          {timeline.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-muted">No uploads match your current filter.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {timeline.slice(0, 60).map((video) => (
                <li key={`${video.channelId}:${video.id}`} className="flex items-center gap-2 pr-2 hover:bg-elevated/40">
                  <button
                    type="button"
                    onClick={() => onSelectVideo?.(youtubeWatchUrl(video.id))}
                    className="group flex flex-1 min-w-0 items-center gap-3 px-3 py-2 text-left cursor-pointer"
                  >
                    <span className="relative shrink-0">
                      <img src={video.thumbnail} alt="" loading="lazy" className="h-10 w-18 rounded-md object-cover" />
                      {video.isNew ? <span className="absolute -right-1 -top-1 size-2 rounded-full bg-accent" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate text-xs leading-snug transition-colors group-hover:text-fg",
                          video.isNew ? "font-medium text-fg" : "text-muted",
                        )}
                      >
                        {video.matchedAlerts.length > 0 ? (
                          <span className="mr-1.5 rounded bg-accent/20 px-1 py-0.5 font-mono text-[9px] uppercase text-accent">
                            ★ {video.matchedAlerts[0]}
                          </span>
                        ) : null}
                        {video.title}
                      </span>
                      <span className="mt-0.5 block font-mono text-[10px] text-subtle">
                        {video.channelTitle} · {timeAgo(video.publishedMs)}
                        {video.views != null ? ` · ${Intl.NumberFormat(undefined, { notation: "compact" }).format(video.views)} views` : ""}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissVideo(video.id)}
                    title="Dismiss from timeline"
                    aria-label={`Dismiss ${video.title}`}
                    className="shrink-0 rounded-md p-1 text-subtle hover:text-fg cursor-pointer"
                  >
                    <EyeOff className="size-3.5" />
                  </button>
                  {onQueueIds ? (
                    <button
                      type="button"
                      onClick={() => {
                        onQueueIds([video.id]);
                      }}
                      title="Send to Bulk Queue"
                      aria-label={`Queue ${video.title} to Bulk`}
                      className="shrink-0 rounded-md border border-border bg-elevated px-2 py-1 text-[10px] text-muted hover:border-accent/40 hover:text-fg cursor-pointer"
                    >
                      + Bulk
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="stagger grid grid-cols-1 gap-3">
          {filteredChannels.map((channel) => (
            <ChannelCard
              key={channel.channelId}
              channel={channel}
              feed={feeds[channel.channelId] ?? { status: "loading", videos: [] }}
              dismissed={dismissedSet}
              editingTags={editingTagsId === channel.channelId}
              tagsDraft={tagsDraft}
              setTagsDraft={setTagsDraft}
              noteDraft={noteDraft}
              setNoteDraft={setNoteDraft}
              onStartEditTags={() => {
                setEditingTagsId(channel.channelId);
                setTagsDraft((channel.tags ?? []).join(", "));
                setNoteDraft(channel.note ?? "");
              }}
              onSaveTags={() => {
                setTags(channel.channelId, normalizeChannelTags(tagsDraft));
                setNote(channel.channelId, noteDraft);
                setEditingTagsId(null);
                toast.success("Updated channel tags & note.");
              }}
              onCancelTags={() => setEditingTagsId(null)}
              onRefresh={() => void loader.load(channel.channelId)}
              onToggleMute={() => toggleMute(channel.channelId)}
              onTogglePin={() => togglePin(channel.channelId)}
              onMarkSeen={(ms) => markSeen(channel.channelId, ms)}
              onRemove={() => remove(channel.channelId)}
              onSelectVideo={onSelectVideo}
              onQueueIds={onQueueIds}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ChannelCard(props: {
  channel: WatchedChannel;
  feed: FeedState;
  dismissed: Set<string>;
  editingTags: boolean;
  tagsDraft: string;
  setTagsDraft: (v: string) => void;
  noteDraft: string;
  setNoteDraft: (v: string) => void;
  onStartEditTags: () => void;
  onSaveTags: () => void;
  onCancelTags: () => void;
  onRefresh: () => void;
  onToggleMute: () => void;
  onTogglePin: () => void;
  onMarkSeen: (ms: number) => void;
  onRemove: () => void;
  onSelectVideo?: (url: string) => void;
  onQueueIds?: (ids: string[]) => void;
}) {
  const { channel, feed } = props;
  const videos = feed.videos;
  const fresh = newSince(videos, channel.lastSeenMs).filter((v) => !props.dismissed.has(v.id));
  const newestMs = videos[0]?.publishedMs ?? channel.lastSeenMs;
  const cadence = useMemo(() => computeChannelCadence(videos), [videos]);

  return (
    <div
      className={cn(
        "rounded-xl border bg-surface overflow-hidden",
        channel.pinned ? "border-accent/45" : "border-border",
        channel.muted && "opacity-60",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/40 px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {channel.pinned ? <Pin className="size-3 shrink-0 text-accent" /> : null}
          <span className="truncate text-sm font-medium text-fg">{channel.title}</span>
          {feed.status === "error" && (
            <span className="rounded-full border border-warn/40 px-1.5 py-0.5 text-[10px] text-warn">
              {videos.length ? "Out of date" : "Unavailable"}
            </span>
          )}
          {channel.muted ? (
            <span className="rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-subtle">
              Muted
            </span>
          ) : null}
          {cadence ? (
            <span className="rounded-full border border-border/70 bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
              {cadence.label}
            </span>
          ) : null}
          {fresh.length > 0 ? (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-accent">
              <Bell className="size-2.5" />
              {fresh.length} new
            </span>
          ) : null}
          {(channel.tags ?? []).map((t) => (
            <span key={t} className="rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-subtle">
              #{t}
            </span>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={props.onTogglePin}
            title={channel.pinned ? "Unpin channel" : "Pin channel to top"}
            aria-label={channel.pinned ? `Unpin ${channel.title}` : `Pin ${channel.title}`}
            className="rounded p-1 text-subtle hover:bg-surface hover:text-fg cursor-pointer"
          >
            <Pin className={cn("size-3.5", channel.pinned && "text-accent")} />
          </button>
          <button
            type="button"
            onClick={props.onToggleMute}
            title={channel.muted ? "Unmute channel" : "Mute in timeline, new upload queues and alerts"}
            aria-label={channel.muted ? `Unmute ${channel.title}` : `Mute ${channel.title}`}
            className="rounded p-1 text-subtle hover:bg-surface hover:text-fg cursor-pointer"
          >
            {channel.muted ? <VolumeX className="size-3.5 text-warn" /> : <Volume2 className="size-3.5" />}
          </button>
          {!channel.muted && fresh.length > 0 && props.onQueueIds ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px] text-accent"
              onClick={() => props.onQueueIds?.(fresh.map((v) => v.id))}
            >
              <ListPlus className="size-3 mr-1" />
              Queue {fresh.length}
            </Button>
          ) : null}
          {fresh.length > 0 ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => props.onMarkSeen(newestMs)}>
              Mark seen
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" className="size-7" aria-label="Edit channel tags and note" onClick={props.onStartEditTags}>
            <Tag className="size-3.5" />
          </Button>
          <Button variant="ghost" size="icon-sm" className="size-7" aria-label="Refresh" onClick={props.onRefresh}>
            <RefreshCw className="size-3.5" />
          </Button>
          <ConfirmAction question="Remove this channel along with its tags and private note?" onConfirm={props.onRemove}>
            <Button variant="ghost" size="icon-sm" className="size-7" aria-label="Remove channel">
              <Trash2 className="size-3.5" />
            </Button>
          </ConfirmAction>
        </div>
      </div>

      {channel.note && !props.editingTags ? (
        <p className="border-b border-border/60 bg-elevated/15 px-3.5 py-1.5 text-[11px] italic text-muted">
          {channel.note}
        </p>
      ) : null}

      {props.editingTags ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            props.onSaveTags();
          }}
          className="flex flex-col gap-2 border-b border-border bg-elevated/20 px-3.5 py-2 text-xs sm:flex-row sm:items-center"
        >
          <input
            type="text"
            aria-label="Channel tags" value={props.tagsDraft}
            onChange={(e) => props.setTagsDraft(e.target.value)}
            placeholder="Tags (comma separated, e.g. tech, podcasts)"
            className="h-7 flex-1 rounded border border-border bg-surface px-2 text-xs text-fg"
            autoFocus
          />
          <input
            type="text"
            aria-label="Private channel note" value={props.noteDraft}
            onChange={(e) => props.setNoteDraft(e.target.value)}
            placeholder="Private channel note (optional)…"
            className="h-7 flex-1 rounded border border-border bg-surface px-2 text-xs text-fg"
          />
          <div className="flex items-center gap-1">
            <Button type="submit" size="sm" className="h-7 text-[11px]">
              Save
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 text-[11px]" onClick={props.onCancelTags}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}

      {feed.status === "loading" ? (
        <p className="flex items-center gap-2 px-3.5 py-3 text-xs text-muted">
          <Loader2 className="size-3.5 animate-spin" />
          Loading latest…
        </p>
      ) : feed.status === "error" ? (
        <p role="status" className="px-3.5 py-3 text-xs text-warn">
          Refresh failed. {feed.message} {videos.length > 0 && "Showing previous uploads."}
        </p>
      ) : null}
      {videos.length > 0 && (
        <ul className="divide-y divide-border/60">
          {videos.slice(0, 6).map((video) => {
            const isNew = video.publishedMs > channel.lastSeenMs;
            return (
              <li key={video.id} className="flex items-center gap-2 pr-2 hover:bg-elevated/40">
                <button
                  type="button"
                  onClick={() => props.onSelectVideo?.(youtubeWatchUrl(video.id))}
                  className="group flex flex-1 min-w-0 items-center gap-3 px-3 py-2 text-left transition-colors cursor-pointer"
                >
                  <span className="relative shrink-0">
                    <img src={video.thumbnail} alt="" loading="lazy" className="h-9 w-16 rounded-md object-cover" />
                    {isNew ? <span className="absolute -right-1 -top-1 size-2 rounded-full bg-accent" /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate text-xs leading-snug transition-colors group-hover:text-fg",
                        isNew ? "font-medium text-fg" : "text-muted",
                      )}
                    >
                      {video.title}
                    </span>
                    <span className="mt-0.5 block font-mono text-[10px] text-subtle">
                      {timeAgo(video.publishedMs)}
                      {video.views != null ? ` · ${Intl.NumberFormat(undefined, { notation: "compact" }).format(video.views)} views` : ""}
                    </span>
                  </span>
                </button>
                {props.onQueueIds ? (
                  <button
                    type="button"
                    onClick={() => props.onQueueIds?.([video.id])}
                    className="shrink-0 rounded border border-border bg-elevated px-1.5 py-0.5 text-[10px] text-muted hover:text-fg cursor-pointer"
                  >
                    + Bulk
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

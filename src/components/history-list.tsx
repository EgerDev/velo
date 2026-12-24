import { ConfirmAction } from "@/components/ui/confirm-action";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  BarChart3,
  Bookmark,
  Clock,
  Download,
  ExternalLink,
  FolderHeart,
  HardDrive,
  HardDriveDownload,
  Link2,
  ListPlus,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatBytes, formatDuration } from "@/lib/youtube";
import { downloadTextFile } from "@/lib/download-file";
import { useHistoryStore, type HistoryItem } from "@/lib/history-store";
import {
  buildCollectionShareLink,
  buildDailyActivitySeries,
  computeDownloadStats,
  exportCollectionJson,
  exportCollectionM3u8,
  exportCollectionMarkdown,
  exportHistoryCsv,
  exportHistoryJson,
  filterHistoryItems,
  type HistoryFilterKind,
} from "@/lib/history-tools";
import { useCollectionsStore } from "@/lib/collections-store";
import { useWatchStore } from "@/lib/watch-store";
import {
  BOOKMARK_TAGS,
  exportBookmarksAs,
  useBookmarksStore,
  type BookmarkTag,
} from "@/lib/bookmarks-store";
import { sanitizePreferences, usePreferencesStore } from "@/lib/preferences-store";
import { useCustomPromptsStore } from "@/lib/prompt-store";
import { createEmptyDownloadArchive, readDownloadArchive, writeDownloadArchive } from "@/lib/download-archive";
import {
  createWorkspaceBackup,
  FULL_BACKUP_SCOPE,
  inspectVeloStorageBreakdown,
  parseWorkspaceBackup,
  serializeWorkspaceBackup,
  type BackupScope,
} from "@/lib/workspace-backup";
import {
  cacheKey,
  clearCachedMedia,
  listCachedKeys,
  listCachedMediaSummaries,
  removeCachedKey,
  removeCachedMedia,
  storageStatus,
  type CachedMediaSummary,
  type StorageStatus,
} from "@/lib/media-cache";
import { downloadCacheVariant } from "@/lib/download-variant";

function timeAgo(ts: number): string {
  const delta = Date.now() - ts;
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

type HistoryListProps = {
  onOpen: (item: HistoryItem) => void;
  onRedownload: (item: HistoryItem) => void;
  onQueueIds?: (videoIds: string[]) => void;
  downloading?: boolean;
};

type LibraryTab = "history" | "collections" | "bookmarks" | "stats" | "backup";

export function HistoryList({ onOpen, onRedownload, onQueueIds, downloading }: HistoryListProps) {
  const ownerId = useHistoryStore((s) => s.ownerId);
  const items = useHistoryStore((s) => s.items);
  const updateMeta = useHistoryStore((s) => s.updateMeta);
  const remove = useHistoryStore((s) => s.remove);
  const replaceHistory = useHistoryStore((s) => s.replaceItems);
  const clear = useHistoryStore((s) => s.clear);

  const collections = useCollectionsStore((s) => s.collections);
  const createCollection = useCollectionsStore((s) => s.createCollection);
  const deleteCollection = useCollectionsStore((s) => s.deleteCollection);
  const toggleFavorite = useCollectionsStore((s) => s.toggleFavorite);
  const removeFromCollection = useCollectionsStore((s) => s.removeVideoFromCollection);
  const replaceCollections = useCollectionsStore((s) => s.replaceAll);

  const [tab, setTab] = useState<LibraryTab>("history");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<HistoryFilterKind>("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const [cachedKeys, setCachedKeys] = useState<Set<string>>(new Set());
  const [cachedFiles, setCachedFiles] = useState<CachedMediaSummary[]>([]);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [editingMetaId, setEditingMetaId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [newCollectionName, setNewCollectionName] = useState("");
  const [activeCollectionId, setActiveCollectionId] = useState("favorites");
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const favoriteIds = useMemo(() => {
    const fav = collections.find((c) => c.id === "favorites");
    return new Set(fav?.items.map((v) => v.id) ?? []);
  }, [collections]);

  const filteredHistory = useMemo(
    () => filterHistoryItems(items, { query, kind }),
    [items, query, kind],
  );

  const stats = useMemo(() => computeDownloadStats(items), [items]);
  const activity14d = useMemo(() => buildDailyActivitySeries(items, 14), [items]);
  const maxDailyCount = useMemo(() => Math.max(1, ...activity14d.map((d) => d.count)), [activity14d]);
  const totalCachedBytes = useMemo(() => cachedFiles.reduce((s, f) => s + f.size, 0), [cachedFiles]);
  const activeCollection = collections.find((c) => c.id === activeCollectionId) ?? collections[0];

  async function refreshCache() {
    const [keys, files, status] = await Promise.all([
      listCachedKeys(),
      listCachedMediaSummaries(),
      storageStatus(),
    ]);
    setCachedKeys(new Set(keys));
    setCachedFiles(files);
    setStorage(status);
  }

  useEffect(() => {
    void refreshCache();
  }, [items]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const [backupScope, setBackupScope] = useState<BackupScope>({ ...FULL_BACKUP_SCOPE });
  const storageBreakdown = tab === "backup" ? inspectVeloStorageBreakdown() : { totalBytes: 0, buckets: [] };

  function handleExportWorkspace() {
    const backup = createWorkspaceBackup({
      preferences: sanitizePreferences(usePreferencesStore.getState()),
      history: backupScope.history ? items : [],
      collections: backupScope.collections ? collections : [],
      watchedChannels: backupScope.watchedChannels ? useWatchStore.getState().channels : [],
      bookmarks: backupScope.bookmarks ? useBookmarksStore.getState().items : [],
      customPrompts: backupScope.customPrompts ? useCustomPromptsStore.getState().prompts : [],
      downloadArchive: backupScope.downloadArchive ? readDownloadArchive(ownerId) : createEmptyDownloadArchive(),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      serializeWorkspaceBackup(backup),
      `velo-workspace-${stamp}.json`,
      "application/json;charset=utf-8",
    );
    toast.success("Exported Velo workspace backup.");
  }

  async function handleRestoreWorkspace(file: File) {
    const text = await file.text();
    const { backup, error } = parseWorkspaceBackup(text);
    if (error || !backup) {
      toast.error(error ?? "Invalid backup file.");
      return;
    }
    const restored: string[] = [];
    if (backupScope.preferences) {
      usePreferencesStore.getState().update(backup.preferences);
      restored.push("preferences");
    }
    if (backupScope.history) {
      replaceHistory(backup.history);
      restored.push(`${backup.history.length} history`);
    }
    if (backupScope.collections) {
      replaceCollections(backup.collections);
      restored.push(`${backup.collections.length} lists`);
    }
    if (backupScope.watchedChannels) {
      useWatchStore.getState().replaceAll(backup.watchedChannels);
      restored.push(`${backup.watchedChannels.length} channels`);
    }
    if (backupScope.bookmarks) {
      useBookmarksStore.getState().replaceAll(backup.bookmarks);
      restored.push(`${backup.bookmarks.length} notes`);
    }
    if (backupScope.customPrompts) {
      useCustomPromptsStore.getState().replaceAll(backup.customPrompts);
      restored.push(`${backup.customPrompts.length} prompts`);
    }
    if (backupScope.downloadArchive) {
      writeDownloadArchive(ownerId, backup.downloadArchive);
      restored.push("archive");
    }
    toast.success(`Restored selected workspace slices (${restored.join(", ") || "none"}).`);
  }

  function handleCreateCollection(e: FormEvent) {
    e.preventDefault();
    const created = createCollection(newCollectionName);
    if (!created) return;
    setActiveCollectionId(created.id);
    setNewCollectionName("");
    toast.success(`Created collection "${created.name}".`);
  }

  const persistHint = storage?.persisted
    ? "Copies stay until you clear this site."
    : storage && storage.quota > 0 && storage.quota < 50 * 1024 * 1024
      ? "This preview’s storage quota is small — a 1080p file may not cache."
      : "Chrome may drop copies if storage is low or you clear cookies.";
  const quotaLabel =
    storage && storage.quota > 0
      ? `${formatBytes(storage.usage)} / ${formatBytes(storage.quota)} (${Math.round(storage.percent)}%)`
      : storage && storage.usage > 0
        ? `${formatBytes(storage.usage)} cached`
        : "";

  const allBookmarks = useBookmarksStore((s) => s.items);
  const removeBookmark = useBookmarksStore((s) => s.remove);
  const [bookmarkQuery, setBookmarkQuery] = useState("");
  const [bookmarkTagFilter, setBookmarkTagFilter] = useState<BookmarkTag | "all">("all");
  const filteredBookmarks = useMemo(() => {
    const q = bookmarkQuery.trim().toLowerCase();
    return allBookmarks.filter((b) => {
      if (bookmarkTagFilter !== "all" && b.tag !== bookmarkTagFilter) return false;
      if (!q) return true;
      return (
        b.note.toLowerCase().includes(q) ||
        b.videoTitle.toLowerCase().includes(q) ||
        b.videoId.toLowerCase().includes(q)
      );
    });
  }, [allBookmarks, bookmarkQuery, bookmarkTagFilter]);

  const tabItems: Array<{ id: LibraryTab; label: string; Icon: typeof Clock }> = [
    { id: "history", label: `History (${items.length})`, Icon: Clock },
    { id: "collections", label: "Lists", Icon: FolderHeart },
    { id: "bookmarks", label: `Notes (${allBookmarks.length})`, Icon: Bookmark },
    { id: "stats", label: "Stats", Icon: BarChart3 },
    { id: "backup", label: "Backup", Icon: HardDriveDownload },
  ];

  return (
    <div className="flex flex-col gap-3 max-h-[75dvh] overflow-y-auto pr-0.5">
      {/* Library Tabs */}
      <div className="grid grid-cols-5 gap-1 rounded-lg border border-border bg-elevated/60 p-1">
        {tabItems.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              "inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer",
              tab === id ? "bg-accent text-accent-fg" : "text-muted hover:text-fg",
            )}
          >
            <Icon className="size-3 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>

      {tab === "history" ? (
        items.length === 0 ? (
          <div className="px-2 py-6">
            <p className="font-display text-lg tracking-[var(--tracking-tight)] text-fg">No cuts yet</p>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
              Saved files land here (up to 250 items locally) so you can search, export, or open them again without hunting for the link.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-subtle">
                  {persistHint}
                  {quotaLabel ? ` · ${quotaLabel}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => {
                    downloadTextFile(exportHistoryCsv(filteredHistory), "velo-history.csv", "text/csv;charset=utf-8");
                    toast.success("Exported velo-history.csv");
                  }}
                >
                  .CSV
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => {
                    downloadTextFile(exportHistoryJson(filteredHistory), "velo-history.json", "application/json;charset=utf-8");
                    toast.success("Exported velo-history.json");
                  }}
                >
                  .JSON
                </Button>
                <Button
                  variant={confirmClear ? "destructive" : "ghost"}
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={() => {
                    if (confirmClear) {
                      void clearCachedMedia();
                      clear();
                      setCachedKeys(new Set());
                      setConfirmClear(false);
                    } else {
                      setConfirmClear(true);
                    }
                  }}
                >
                  {confirmClear ? "Confirm clear" : "Clear"}
                </Button>
              </div>
            </div>

            {/* Search & Kind Filter */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-2 size-3.5 text-subtle" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search saved history…"
                  aria-label="Search history"
                  className="h-8 w-full rounded-lg border border-border bg-elevated pl-8 pr-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
              {(["all", "video", "audio"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={cn(
                    "h-8 rounded-lg border px-2 text-[11px] capitalize cursor-pointer",
                    kind === k
                      ? "border-accent/50 bg-accent/15 text-accent font-medium"
                      : "border-border bg-elevated text-muted hover:text-fg",
                  )}
                >
                  {k}
                </button>
              ))}
            </div>

            {filteredHistory.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">No saved items match that filter.</p>
            ) : (
              <ul className="stagger flex flex-col gap-2">
                {filteredHistory.map((item) => {
                  const local = cachedKeys.has(
                    cacheKey(
                      item.id,
                      item.lastItag,
                      undefined,
                      downloadCacheVariant({ postprocess: item.postprocess, audioTrack: item.audioTrack }),
                    ),
                  );
                  const starred = favoriteIds.has(item.id);
                  return (
                    <li key={`${item.id}-${item.downloadedAt}`}>
                      <article className="lift glass group flex gap-2.5 rounded-xl p-2">
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-hidden="true"
                          onClick={() => onOpen(item)}
                          className="relative h-14 w-24 shrink-0 overflow-hidden rounded-md bg-elevated cursor-pointer"
                        >
                          <img
                            src={item.thumbnail}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="size-full object-cover outline outline-1 -outline-offset-1 outline-fg/10"
                          />
                        </button>
                        <div className="min-w-0 flex-1">
                          <button type="button" onClick={() => onOpen(item)} className="block w-full text-left cursor-pointer">
                            <h3 className="truncate text-xs font-medium text-fg">{item.title}</h3>
                            <p className="mt-0.5 truncate text-[11px] text-muted">
                              {item.author}
                              {item.duration != null ? ` · ${formatDuration(item.duration)}` : ""}
                            </p>
                          </button>
                          <p className="mt-0.5 truncate text-[10px] text-subtle">
                            {item.lastPreset} · {timeAgo(item.downloadedAt)}
                            {local ? " · cached" : ""}
                          </p>
                          {item.note || (item.tags && item.tags.length > 0) ? (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                              {item.note ? (
                                <span className="truncate text-muted italic">“{item.note}”</span>
                              ) : null}
                              {(item.tags ?? []).map((t) => (
                                <span key={t} className="rounded bg-elevated px-1 py-0.5 font-mono text-[9px] text-accent">
                                  #{t}
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {editingMetaId === item.id ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                updateMeta(item.id, {
                                  note: noteDraft,
                                  tags: tagsDraft.split(/[,\s]+/),
                                });
                                setEditingMetaId(null);
                                toast.success("Saved note & tags.");
                              }}
                              className="mt-1.5 space-y-1 rounded border border-border bg-surface p-1.5 text-[10px]"
                            >
                              <input
                                type="text"
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                placeholder="Personal note…"
                                aria-label="History item note"
                                className="h-6 w-full rounded border border-border bg-elevated px-1.5 text-[10px] text-fg"
                              />
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={tagsDraft}
                                  onChange={(e) => setTagsDraft(e.target.value)}
                                  placeholder="Tags: music, study"
                                  aria-label="History item tags"
                                  className="h-6 flex-1 rounded border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
                                />
                                <button
                                  type="submit"
                                  className="h-6 rounded bg-accent px-2 text-[10px] font-medium text-accent-fg cursor-pointer"
                                >
                                  Save
                                </button>
                              </div>
                            </form>
                          ) : null}
                          <div className="mt-1 flex items-center gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-6"
                              disabled={downloading}
                              aria-label={local ? "Save copy" : "Fetch from YouTube again"}
                              onClick={() => onRedownload(item)}
                            >
                              <Download className="size-3" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className={cn("size-6", (item.note || item.tags?.length) && "text-accent")}
                              aria-label="Edit note and tags"
                              onClick={() => {
                                if (editingMetaId === item.id) {
                                  setEditingMetaId(null);
                                } else {
                                  setEditingMetaId(item.id);
                                  setNoteDraft(item.note ?? "");
                                  setTagsDraft((item.tags ?? []).join(", "));
                                }
                              }}
                            >
                              <Pencil className="size-3" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className={cn("size-6", starred && "text-accent")}
                              aria-label={starred ? "Remove from Favorites" : "Add to Favorites"}
                              onClick={() => {
                                const added = toggleFavorite({
                                  id: item.id,
                                  title: item.title,
                                  author: item.author,
                                  thumbnail: item.thumbnail,
                                  duration: item.duration,
                                  url: item.url,
                                });
                                toast.success(added ? "Added to Favorites." : "Removed from Favorites.");
                              }}
                            >
                              <Star className={cn("size-3", starred && "fill-current")} />
                            </Button>
                            <Button variant="ghost" size="icon-sm" className="size-6" asChild>
                              <a href={item.url} target="_blank" rel="noreferrer" aria-label="Open on YouTube">
                                <ExternalLink className="size-3" />
                              </a>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="size-6"
                              aria-label="Remove from history"
                              onClick={() => {
                                void removeCachedMedia(item.id).catch(() => undefined);
                                remove(item.id);
                              }}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          </div>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )
      ) : tab === "collections" ? (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-1">
            {collections.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setActiveCollectionId(c.id)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 font-mono text-[11px] cursor-pointer",
                  activeCollection?.id === c.id
                    ? "border-accent/50 bg-accent/15 text-accent font-medium"
                    : "border-border bg-elevated text-muted hover:text-fg",
                )}
              >
                {c.name} ({c.items.length})
              </button>
            ))}
          </div>

          <form onSubmit={handleCreateCollection} className="flex gap-1.5">
            <input
              type="text"
              value={newCollectionName}
              onChange={(e) => setNewCollectionName(e.target.value)}
              placeholder="New collection name…"
              aria-label="New collection name"
              className="h-8 flex-1 rounded-lg border border-border bg-elevated px-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <Button type="submit" size="sm" className="h-8 gap-1 text-xs" disabled={!newCollectionName.trim()}>
              <Plus className="size-3" />
              Create
            </Button>
          </form>

          {activeCollection ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-fg">{activeCollection.name}</span>
                <div className="flex items-center gap-1.5">
                  {activeCollection.items.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 font-mono text-[10px]"
                        onClick={() => {
                          downloadTextFile(
                            exportCollectionMarkdown(activeCollection),
                            `${activeCollection.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`,
                            "text/markdown;charset=utf-8",
                          );
                          toast.success("Exported Markdown collection.");
                        }}
                      >
                        .MD
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 font-mono text-[10px]"
                        onClick={() => {
                          downloadTextFile(
                            exportCollectionM3u8(activeCollection),
                            `${activeCollection.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.m3u8`,
                            "application/vnd.apple.mpegurl;charset=utf-8",
                          );
                          toast.success("Exported .M3U8 playlist.");
                        }}
                      >
                        .M3U8
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 font-mono text-[10px]"
                        onClick={() => {
                          downloadTextFile(
                            exportCollectionJson(activeCollection),
                            `${activeCollection.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`,
                            "application/json;charset=utf-8",
                          );
                          toast.success("Exported JSON collection.");
                        }}
                      >
                        .JSON
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 font-mono text-[10px] gap-1"
                        onClick={() => {
                          const origin = typeof window !== "undefined" ? window.location.origin : "https://velo.app";
                          void navigator.clipboard
                            .writeText(buildCollectionShareLink(origin, activeCollection))
                            .then(() => toast.success("Copied shareable collection batch link."))
                            .catch(() => toast.error("Clipboard blocked."));
                        }}
                      >
                        <Link2 className="size-3" />
                        Share
                      </Button>
                    </div>
                  ) : null}
                  {activeCollection.items.length > 0 && onQueueIds ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 gap-1 text-[11px]"
                      onClick={() => {
                        onQueueIds(activeCollection.items.map((v) => v.id));
                        toast.success(`Queued ${activeCollection.items.length} item(s) to Bulk.`);
                      }}
                    >
                      <ListPlus className="size-3" />
                      Queue to Bulk
                    </Button>
                  ) : null}
                  {activeCollection.id !== "favorites" ? (
                    <ConfirmAction question={`Delete the collection “${activeCollection.name}”?`} onConfirm={() => {
                        deleteCollection(activeCollection.id);
                        setActiveCollectionId("favorites");
                      }}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[11px] text-danger hover:bg-danger/10"
                      >
                        Delete
                      </Button>
                    </ConfirmAction>
                  ) : null}
                </div>
              </div>

              {activeCollection.items.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-elevated/40 p-4 text-center text-muted">
                  Star any video from the downloader or History to save it into this collection.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {activeCollection.items.map((v) => (
                    <li
                      key={v.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-elevated/40 p-2"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onOpen({
                            ...v,
                            lastItag: 137,
                            lastPreset: "Video",
                            lastExt: "mp4",
                            downloadedAt: v.savedAt,
                          })
                        }
                        className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                      >
                        <img src={v.thumbnail} alt="" loading="lazy" className="h-9 w-16 shrink-0 rounded object-cover" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-fg">{v.title}</span>
                          <span className="block truncate text-[10px] text-subtle">
                            {v.author}
                            {v.duration ? ` · ${formatDuration(v.duration)}` : ""}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromCollection(activeCollection.id, v.id)}
                        aria-label={`Remove ${v.title}`}
                        className="p-1 text-subtle hover:text-danger cursor-pointer"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      ) : tab === "bookmarks" ? (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="pointer-events-none absolute left-2.5 top-2 size-3.5 text-subtle" />
              <input
                type="text"
                value={bookmarkQuery}
                onChange={(e) => setBookmarkQuery(e.target.value)}
                placeholder="Search notes across all videos…"
                aria-label="Search all bookmarks"
                className="h-8 w-full rounded-lg border border-border bg-elevated pl-8 pr-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-[11px]"
              disabled={filteredBookmarks.length === 0}
              onClick={() => {
                const out = exportBookmarksAs("All Velo Bookmarks", null, filteredBookmarks, "markdown");
                downloadTextFile(out.content, "velo-all-bookmarks.md", out.mime);
                toast.success(`Exported ${filteredBookmarks.length} bookmarks (.md)`);
              }}
            >
              <Download className="size-3" />
              .md
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-[11px]"
              disabled={filteredBookmarks.length === 0}
              onClick={() => {
                const out = exportBookmarksAs("All Velo Bookmarks", null, filteredBookmarks, "csv");
                downloadTextFile(out.content, "velo-all-bookmarks.csv", out.mime);
                toast.success(`Exported ${filteredBookmarks.length} bookmarks (.csv)`);
              }}
            >
              <Download className="size-3" />
              .csv
            </Button>
          </div>
          <div className="flex flex-wrap gap-1 text-[10px]">
            <button
              type="button"
              onClick={() => setBookmarkTagFilter("all")}
              className={cn(
                "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                bookmarkTagFilter === "all"
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : "border-border bg-elevated text-muted hover:text-fg",
              )}
            >
              All ({allBookmarks.length})
            </button>
            {BOOKMARK_TAGS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setBookmarkTagFilter(t.id)}
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                  bookmarkTagFilter === t.id
                    ? "border-accent/50 bg-accent/15 text-accent"
                    : "border-border bg-elevated text-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          {filteredBookmarks.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-muted">
              {allBookmarks.length === 0
                ? "No timestamped notes saved yet. Add bookmarks inside any resolved video."
                : "No bookmarks match that search or tag."}
            </p>
          ) : (
            <ul className="divide-y divide-border/50 rounded-lg border border-border bg-elevated/40">
              {filteredBookmarks.slice(0, 120).map((b) => (
                <li key={b.id} className="flex items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        {formatDuration(b.timestampSec)}
                      </span>
                      {b.tag ? (
                        <span className="rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono text-[9px] uppercase text-muted">
                          {b.tag}
                        </span>
                      ) : null}
                      <span className="truncate font-medium text-fg">{b.videoTitle}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted break-words">{b.note}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        onOpen({
                          id: b.videoId,
                          url: `https://www.youtube.com/watch?v=${b.videoId}&t=${b.timestampSec}`,
                          title: b.videoTitle,
                          author: "",
                          thumbnail: `https://i.ytimg.com/vi/${b.videoId}/hqdefault.jpg`,
                          duration: null,
                          lastItag: 137,
                          lastPreset: "Full HD",
                          lastExt: "mp4",
                          downloadedAt: b.createdAt,
                        })
                      }
                      className="rounded p-1 text-subtle hover:bg-elevated hover:text-accent cursor-pointer"
                      title="Open video at timestamp"
                      aria-label={`Open ${b.videoTitle} at ${formatDuration(b.timestampSec)}`}
                    >
                      <ExternalLink className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeBookmark(b.id)}
                      className="rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger cursor-pointer"
                      aria-label="Delete bookmark"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : tab === "stats" ? (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-border bg-elevated/50 p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-subtle font-mono">Total saved</p>
              <p className="mt-1 font-display text-xl text-fg tabular-nums">{stats.totalDownloads}</p>
              <p className="text-[10px] text-muted">{stats.last7DaysCount} in last 7d</p>
            </div>
            <div className="rounded-lg border border-border bg-elevated/50 p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-subtle font-mono">Saved runtime</p>
              <p className="mt-1 font-display text-xl text-fg tabular-nums">
                {stats.totalDurationSec > 0 ? formatDuration(stats.totalDurationSec) : "0:00"}
              </p>
              <p className="text-[10px] text-muted">{stats.uniqueChannels} unique channels</p>
            </div>
            <div className="rounded-lg border border-border bg-elevated/50 p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-subtle font-mono">Video vs Audio</p>
              <p className="mt-1 font-mono text-sm text-fg">
                {stats.videoCount} video · {stats.audioCount} audio
              </p>
            </div>
            <div className="rounded-lg border border-border bg-elevated/50 p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-subtle font-mono">Top formats</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {stats.formatBreakdown.length ? (
                  stats.formatBreakdown.map((f) => (
                    <span key={f.ext} className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-accent">
                      .{f.ext} ({f.count})
                    </span>
                  ))
                ) : (
                  <span className="text-subtle">—</span>
                )}
              </div>
            </div>
          </div>

          {/* 14-Day Activity Sparkline Bar Chart */}
          <div className="rounded-lg border border-border bg-elevated/40 p-2.5 space-y-2">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-subtle">
              <span>14-day activity</span>
              <span>{activity14d.reduce((s, p) => s + p.count, 0)} saves</span>
            </div>
            <div className="flex items-end gap-1 h-16 pt-2" role="img" aria-label="14-day download activity bar chart">
              {activity14d.map((pt) => {
                const heightPct = pt.count > 0 ? Math.max(12, Math.round((pt.count / maxDailyCount) * 100)) : 4;
                return (
                  <div
                    key={pt.dateKey}
                    className="flex-1 flex flex-col items-center justify-end h-full group"
                    title={`${pt.dateKey}: ${pt.count} save${pt.count === 1 ? "" : "s"}`}
                  >
                    <div
                      className={cn(
                        "w-full rounded-t transition-interactive",
                        pt.count > 0 ? "bg-accent group-hover:bg-accent/80" : "bg-border/60",
                      )}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex justify-between font-mono text-[9px] text-subtle">
              <span>{activity14d[0]?.label}</span>
              <span>{activity14d[Math.floor(activity14d.length / 2)]?.label}</span>
              <span>Today</span>
            </div>
          </div>

          {stats.topChannels.length > 0 ? (
            <div className="rounded-lg border border-border bg-elevated/40 p-2.5 space-y-1.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">Top channels saved</p>
              {stats.topChannels.map((ch) => (
                <div key={ch.author} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate text-fg">{ch.author}</span>
                  <span className="font-mono text-[11px] text-accent shrink-0">{ch.count}</span>
                </div>
              ))}
            </div>
          ) : null}
          <p className="text-[11px] text-subtle">
            Computed locally from your browser history shelf — never sent to any analytics service.
          </p>
        </div>
      ) : (
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-border bg-elevated/50 p-3 space-y-2.5">
            <p className="font-semibold text-fg">Selective Workspace Backup & Restore</p>
            <p className="text-muted leading-relaxed">
              Choose which local workspace slices to include when exporting or restoring a portable JSON snapshot:
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-0.5 text-[11px] text-fg">
              {(
                [
                  ["preferences", "Preferences"],
                  ["history", "History"],
                  ["collections", "Lists & Favorites"],
                  ["watchedChannels", "Watch Channels"],
                  ["bookmarks", "Video Notes"],
                  ["customPrompts", "Custom Prompts"],
                  ["downloadArchive", "Duplicate Archive"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupScope[key]}
                    onChange={(e) => setBackupScope((prev) => ({ ...prev, [key]: e.target.checked }))}
                    className="size-3.5 rounded border-border accent-[var(--accent)]"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="button" size="sm" className="h-8 gap-1.5 text-xs" onClick={handleExportWorkspace}>
                <Download className="size-3.5" />
                Export Selected (.json)
              </Button>
              <input
                ref={restoreInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleRestoreWorkspace(f);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => restoreInputRef.current?.click()}
              >
                <Upload className="size-3.5" />
                Restore Selected (.json)
              </Button>
            </div>
          </div>

          {/* LocalStorage Workspace Breakdown Inspector */}
          {storageBreakdown.buckets.length > 0 ? (
            <div className="rounded-lg border border-border bg-elevated/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-fg">Local Storage Breakdown</span>
                <span className="font-mono text-[10px] text-accent">
                  {(storageBreakdown.totalBytes / 1024).toFixed(1)} KB total
                </span>
              </div>
              <div className="space-y-1.5">
                {storageBreakdown.buckets.map((bucket) => {
                  const pct = Math.max(4, Math.round((bucket.bytes / Math.max(1, storageBreakdown.totalBytes)) * 100));
                  return (
                    <div key={bucket.category} className="space-y-0.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-muted">{bucket.category}</span>
                        <span className="font-mono text-[10px] text-fg">
                          {(bucket.bytes / 1024).toFixed(1)} KB ({bucket.keys})
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-border/60 overflow-hidden">
                        <div className="h-full rounded-full bg-accent/70" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <p className="text-[11px] text-subtle">
            Session cookies are deliberately excluded from workspace backups for security.
          </p>

          {/* Browser Media Cache Inspector */}
          <div className="rounded-lg border border-border bg-elevated/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <HardDrive className="size-3.5 text-accent" />
                <span className="font-semibold text-fg">
                  Browser Media Cache ({cachedFiles.length} · {formatBytes(totalCachedBytes)})
                </span>
              </div>
              {cachedFiles.length > 0 ? (
                <ConfirmAction
                  question="Delete all cached media copies from this browser?"
                  onConfirm={() => {
                    void clearCachedMedia().then(() => {
                      void refreshCache();
                      toast.success("Cleared cached media copies.");
                    }).catch(() => toast.error("Could not clear the media cache. Try again."));
                  }}
                >
                  <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-[10px] text-danger hover:bg-danger/10">
                    Clear Cache
                  </Button>
                </ConfirmAction>
              ) : null}
            </div>
            {cachedFiles.length === 0 ? (
              <p className="text-[11px] text-muted">
                No local IndexedDB media blobs cached yet. Downloaded files cache here automatically for instant re-saves & Audio Studio reuse.
              </p>
            ) : (
              <ul className="divide-y divide-border/50 max-h-40 overflow-y-auto">
                {cachedFiles.map((file) => (
                  <li key={file.key} className="flex items-center justify-between gap-2 py-1.5 text-[11px]">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-fg">{file.filename}</p>
                      <p className="text-[10px] text-subtle">
                        {formatBytes(file.size)} · itag {file.itag} · {timeAgo(file.savedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void removeCachedKey(file.key).then(() => {
                          void refreshCache();
                          toast.success("Removed cached copy.");
                        });
                      }}
                      aria-label={`Delete cached ${file.filename}`}
                      className="p-1 text-subtle hover:text-danger cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

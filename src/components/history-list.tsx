import { ConfirmAction } from "@/components/ui/confirm-action";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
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
import { historyItemKey, useHistoryStore, type HistoryItem } from "@/lib/history-store";
import {
  buildCollectionShareLink,
  collectionShareIds,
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
import { MAX_COLLECTIONS, MAX_ITEMS_PER_COLLECTION, useCollectionsStore, type SavedVideoEntry } from "@/lib/collections-store";
import {
  BOOKMARK_TAGS,
  exportBookmarksAs,
  useBookmarksStore,
  type BookmarkTag,
} from "@/lib/bookmarks-store";
import { claimLegacyWorkspace, hasLegacyWorkspace, workspaceScope } from "@/lib/workspace-owner";
import {
  backupSections,
  restoreWorkspace,
  snapshotWorkspace,
  type WorkspaceBackup,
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
  storageStatus,
  type CachedMediaSummary,
  type StorageStatus,
} from "@/lib/media-cache";
import { archivedHistoryArtifact } from "@/lib/archive-postprocess";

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

// Only scroll the row, leaving the header and page in place.
function revealSelectedTab(list: HTMLDivElement) {
  const selected = list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (selected) list.scrollLeft = selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2;
}

function LibraryTabs({ tab, onChange, historyCount, bookmarkCount, children }: {
  historyCount: number;
  bookmarkCount: number;
  tab: LibraryTab;
  onChange: (tab: LibraryTab) => void;
  children: ReactNode;
}) {
  const panelId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [moreLeft, setMoreLeft] = useState(false);
  const [moreRight, setMoreRight] = useState(false);

  function updateEdges(list: HTMLDivElement) {
    setMoreLeft(list.scrollLeft > 1);
    setMoreRight(list.scrollWidth - list.scrollLeft - list.clientWidth > 1);
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const reveal = () => {
      revealSelectedTab(list);
      updateEdges(list);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    for (const button of list.querySelectorAll("button")) observer.observe(button);
    return () => observer.disconnect();
  }, [tab]);

  const tabItems: Array<{ id: LibraryTab; label: string; Icon: typeof Clock }> = [
    { id: "history", label: `History (${historyCount})`, Icon: Clock },
    { id: "collections", label: "Lists", Icon: FolderHeart },
    { id: "bookmarks", label: `Notes (${bookmarkCount})`, Icon: Bookmark },
    { id: "stats", label: "Stats", Icon: BarChart3 },
    { id: "backup", label: "Backup", Icon: HardDriveDownload },
  ];

  return (
    <div className="flex flex-col gap-3 [&_:is(button,a,select,label,input[type=text])]:min-h-[44px] [&_:is(button,a,select)]:min-w-[44px]">
      <div className="relative overflow-hidden rounded-lg border border-border bg-elevated/60">
        <div
          ref={listRef}
          role="tablist"
          aria-label="Library"
          onScroll={(event) => updateEdges(event.currentTarget)}
          className="relative flex gap-1 overflow-x-auto overscroll-x-contain p-[4px]"
        >
          {tabItems.map(({ id, label, Icon }, index) => (
            <button
              key={id}
              id={`${panelId}-${id}`}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => {
                if (tab === id && listRef.current) revealSelectedTab(listRef.current);
                else onChange(id);
              }}
              onKeyDown={(event) => {
                let next: number;
                switch (event.key) {
                  case "ArrowLeft": next = (index + tabItems.length - 1) % tabItems.length; break;
                  case "ArrowRight": next = (index + 1) % tabItems.length; break;
                  case "Home": next = 0; break;
                  case "End": next = tabItems.length - 1; break;
                  default: return;
                }
                event.preventDefault();
                onChange(tabItems[next].id);
                listRef.current?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
              }}
              className={cn(
                "inline-flex grow shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                tab === id ? "bg-accent text-accent-fg" : "text-muted hover:text-fg",
              )}
            >
              <Icon aria-hidden className="size-3.5 shrink-0" />
              {label}
            </button>
          ))}
        </div>
        {moreLeft && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-7 bg-linear-to-r from-surface to-transparent" />}
        {moreRight && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-linear-to-l from-surface to-transparent" />}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} tabIndex={0}>
        {children}
      </div>
    </div>
  );
}

export function HistoryList({ onOpen, onRedownload, onQueueIds, downloading }: HistoryListProps) {
  const ownerId = useHistoryStore((s) => s.ownerId);
  const items = useHistoryStore((s) => s.items);
  const updateMeta = useHistoryStore((s) => s.updateMeta);
  const remove = useHistoryStore((s) => s.remove);
  const clear = useHistoryStore((s) => s.clear);

  const collections = useCollectionsStore((s) => s.collections);
  const createCollection = useCollectionsStore((s) => s.createCollection);
  const deleteCollection = useCollectionsStore((s) => s.deleteCollection);
  const toggleVideo = useCollectionsStore((s) => s.toggleVideoInCollection);
  const removeFromCollection = useCollectionsStore((s) => s.removeVideoFromCollection);

  const [tab, setTab] = useState<LibraryTab>("history");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<HistoryFilterKind>("all");
  const [confirmClear, setConfirmClear] = useState(false);
  const [cachedKeys, setCachedKeys] = useState<Set<string>>(new Set());
  const [cachedFiles, setCachedFiles] = useState<CachedMediaSummary[]>([]);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [editingMeta, setEditingMeta] = useState<{ key: string; note: string; tags: string } | null>(null);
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

  const sharedCount = activeCollection ? collectionShareIds(activeCollection).length : 0;

  function toggleList(id: string, video: Omit<SavedVideoEntry, "savedAt">) {
    const list = collections.find((c) => c.id === id);
    if (!list) return;
    const { title, author, thumbnail, duration, url } = video;
    const save = !list.items.some((entry) => entry.id === video.id);
    const added = toggleVideo(id, { id: video.id, title, author, thumbnail, duration, url }, save);
    if (added === null) {
      toast.error("Couldn’t update the list. Check its size and browser storage.");
      return;
    }
    toast.success(`${added ? "Added to" : "Removed from"} ${list.name}.`);
  }

  function listPicker(video: Omit<SavedVideoEntry, "savedAt">) {
    if (collections.length < 2) return null;
    return (
      <select
        value=""
        aria-label={`Choose a list for ${video.title}`}
        className="h-7 max-w-24 rounded border border-border bg-surface px-1 text-[11px] text-fg"
        onChange={(event) => toggleList(event.target.value, video)}
      >
        <option value="" disabled>Lists…</option>
        {collections.filter((list) => list.id !== "favorites").map((list) => {
          const saved = list.items.some((entry) => entry.id === video.id);
          const full = !saved && list.items.length >= MAX_ITEMS_PER_COLLECTION;
          return (
            <option key={list.id} value={list.id} disabled={full}>
              {saved ? "Remove from" : "Add to"} {list.name}{full ? " (full)" : ""}
            </option>
          );
        })}
      </select>
    );
  }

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

  const [preview, setPreview] = useState<WorkspaceBackup | null>(null);
  const [undo, setUndo] = useState<WorkspaceBackup | null>(null);
  const [restoring, setRestoring] = useState(false);
  const readId = useRef(0);
  const sections = preview ? backupSections(preview, backupScope) : [];

  function exportBackup(backup: WorkspaceBackup, prefix: string) {
    const stamp = backup.exportedAt.slice(0, 10);
    downloadTextFile(serializeWorkspaceBackup(backup), `velo-${prefix}-${stamp}.json`, "application/json;charset=utf-8");
  }

  function handleExportWorkspace() {
    try {
      exportBackup(snapshotWorkspace(backupScope), "workspace");
    } catch {
      toast.error("Could not export the selected sections. Check your browser storage.");
    }
  }

  async function handleRestoreWorkspace(file: File) {
    const id = ++readId.current;
    const session = workspaceScope();
    setPreview(null);
    try {
      const text = await file.text();
      if (id !== readId.current || session !== workspaceScope()) return;
      const { backup, error } = parseWorkspaceBackup(text);
      if (!backup) {
        toast.error(error ?? "Invalid backup file.");
        return;
      }
      setPreview(backup);
      if (backup.version === 1) {
        setBackupScope({
          preferences: false, history: false, collections: false, watchedChannels: false,
          bookmarks: false, customPrompts: false, downloadArchive: false,
        });
      }
    } catch {
      if (session === workspaceScope()) toast.error("Could not read the selected file.");
    }
  }

  async function confirmRestore() {
    if (!preview || !sections.length || restoring) return;
    const session = workspaceScope();
    setRestoring(true);
    try {
      const previous = await restoreWorkspace(preview, backupScope);
      if (session !== workspaceScope()) return;
      setUndo(previous);
      setPreview(null);
      toast.success(`Restored ${sections.join(", ")}.`);
    } catch (err) {
      if (session === workspaceScope()) toast.error(err instanceof Error ? err.message : "Restore failed.");
    } finally {
      setRestoring(false);
    }
  }

  function handleCreateCollection(e: FormEvent) {
    e.preventDefault();
    const created = createCollection(newCollectionName);
    if (!created) {
      toast.error(`Couldn’t create the list. Check browser storage and the ${MAX_COLLECTIONS}-list limit.`);
      return;
    }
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

  return (
    <LibraryTabs tab={tab} onChange={setTab} historyCount={items.length} bookmarkCount={allBookmarks.length}>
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
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-[1_1_12rem]">
                <p className="text-xs text-subtle">
                  {persistHint}
                  {quotaLabel ? ` · ${quotaLabel}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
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
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative min-w-0 flex-[1_1_12rem]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search saved history…"
                  aria-label="Search history"
                  className="h-8 w-full rounded-lg border border-border bg-elevated pl-8 pr-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
              <div className="flex items-center gap-1.5">
                {(["all", "video", "audio"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={kind === k}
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
            </div>

            {filteredHistory.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">No saved items match that filter.</p>
            ) : (
              <ul className="stagger flex flex-col gap-2">
                {filteredHistory.map((item) => {
                  const key = historyItemKey(item);
                  const mediaKey = cacheKey(item.id, item.lastItag, ownerId, archivedHistoryArtifact(item).cacheVariant);
                  const local = cachedKeys.has(mediaKey);
                  const starred = favoriteIds.has(item.id);
                  return (
                    <li key={key}>
                      <article className="lift glass group grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-xl p-2">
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
                              {item.clip ? ` · Clip ${formatDuration(item.clip.start)}–${formatDuration(item.clip.end)}` : ""}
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
                        </div>
                        {editingMeta?.key === key ? (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              const patch = {
                                ...(noteDraft !== editingMeta.note ? { note: noteDraft } : {}),
                                ...(tagsDraft !== editingMeta.tags ? { tags: tagsDraft.split(/[,\s]+/) } : {}),
                              };
                              if (Object.keys(patch).length) {
                                const session = workspaceScope();
                                const saved = await updateMeta(key, patch);
                                if (session !== workspaceScope()) return;
                                if (!saved) {
                                  toast.error("Could not save. Check storage or reopen the history item.");
                                  return;
                                }
                                toast.success("Saved history changes.");
                              }
                              setEditingMeta((prev) => prev === editingMeta ? null : prev);
                            }}
                            className="col-span-2 mt-1.5 space-y-1 rounded border border-border bg-surface p-1.5 text-[10px]"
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
                                className="h-6 min-w-0 flex-1 rounded border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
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
                        <div className="col-span-2 flex flex-wrap items-center gap-0.5">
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
                              if (editingMeta?.key === key) {
                                setEditingMeta(null);
                              } else {
                                const note = item.note ?? "";
                                const tags = (item.tags ?? []).join(", ");
                                setEditingMeta({ key, note, tags });
                                setNoteDraft(note);
                                setTagsDraft(tags);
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
                            onClick={() => toggleList("favorites", item)}
                          >
                            <Star className={cn("size-3", starred && "fill-current")} />
                          </Button>
                          {listPicker(item)}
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
                              void removeCachedKey(mediaKey).catch(() => undefined);
                              remove(key);
                            }}
                          >
                            <Trash2 className="size-3" />
                          </Button>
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
                aria-pressed={activeCollection?.id === c.id}
                onClick={() => setActiveCollectionId(c.id)}
                className={cn(
                  "max-w-full rounded-full border px-2.5 py-0.5 font-mono text-[11px] break-all cursor-pointer",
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
              className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-elevated px-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <Button type="submit" size="sm" className="h-8 gap-1 text-xs" disabled={!newCollectionName.trim() || collections.length >= MAX_COLLECTIONS}>
              <Plus className="size-3" />
              Create
            </Button>
          </form>

          {collections.length >= MAX_COLLECTIONS && (
            <p className="text-muted">You have {MAX_COLLECTIONS} lists including Favorites. Delete a list to create another.</p>
          )}

          {activeCollection ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-fg break-all">{activeCollection.name}</span>
                <div className="flex flex-wrap items-center gap-1.5">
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
                        .JSON (all {activeCollection.items.length})
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-1.5 font-mono text-[10px] gap-1"
                        disabled={!sharedCount}
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(buildCollectionShareLink(window.location.origin, activeCollection));
                            toast.success(`Copied link for ${sharedCount} of ${activeCollection.items.length} videos.`);
                          } catch {
                            toast.error("Clipboard blocked. Download the full JSON list instead.");
                          }
                        }}
                      >
                        <Link2 className="size-3" />
                        Share {sharedCount}/{activeCollection.items.length}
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
                      }}
                    >
                      <ListPlus className="size-3" />
                      Queue to Bulk
                    </Button>
                  ) : null}
                  {activeCollection.id !== "favorites" ? (
                    <ConfirmAction question={`Delete the collection “${activeCollection.name}”?`} onConfirm={() => {
                        if (deleteCollection(activeCollection.id)) setActiveCollectionId("favorites");
                        else toast.error("Couldn’t delete the list. Check browser storage.");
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

              {activeCollection.items.length > 0 && (
                <p className="text-[11px] text-muted">
                  JSON exports this list for sharing. To restore lists later, use Backup with Lists &amp; Favorites selected.
                </p>
              )}
              {activeCollection.items.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-elevated/40 p-4 text-center text-muted">
                  {activeCollection.id === "favorites"
                    ? "Star a video in the downloader or History to save it here."
                    : `Choose “Add to ${activeCollection.name}” from Lists on a video in History or Favorites.`}
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {activeCollection.items.map((v) => (
                    <li
                      key={v.id}
                      className="flex flex-wrap items-center justify-end gap-2 rounded-lg border border-border/60 bg-elevated/40 p-2"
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
                        className="flex min-w-0 flex-[1_1_10rem] items-center gap-2 text-left cursor-pointer"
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
                      {activeCollection.id === "favorites" && listPicker(v)}
                      <button
                        type="button"
                        onClick={() => {
                          if (!removeFromCollection(activeCollection.id, v.id)) {
                            toast.error("Couldn’t remove the video. Check browser storage.");
                          }
                        }}
                        aria-label={`Remove ${v.title}`}
                        className="grid place-items-center p-1 text-subtle hover:text-danger cursor-pointer"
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
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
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
              aria-pressed={bookmarkTagFilter === "all"}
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
                aria-pressed={bookmarkTagFilter === t.id}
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
                      className="grid place-items-center rounded p-1 text-subtle hover:bg-elevated hover:text-accent cursor-pointer"
                      title="Open video at timestamp"
                      aria-label={`Open ${b.videoTitle} at ${formatDuration(b.timestampSec)}`}
                    >
                      <ExternalLink className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeBookmark(b.id)}
                      className="grid place-items-center rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger cursor-pointer"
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
              Choose what to export or restore. Preferences apply to everyone using this browser.
              Other sections belong to the current workspace.
            </p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-1.5 pt-0.5 text-[11px] text-fg">
              {(
                [
                  ["preferences", "Shared preferences"],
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
                    disabled={restoring || (preview !== null && !preview.included.includes(key))}
                    checked={backupScope[key] && (!preview || preview.included.includes(key))}
                    onChange={(e) => setBackupScope((prev) => ({ ...prev, [key]: e.target.checked }))}
                    className="size-3.5 shrink-0 rounded border-border accent-accent"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {!preview && <Button type="button" size="sm" className="h-8 gap-1.5 text-xs"
                disabled={!Object.values(backupScope).some(Boolean)} onClick={handleExportWorkspace}>
                <Download className="size-3.5" />
                Export Selected (.json)
              </Button>}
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
                disabled={restoring}
                onClick={() => restoreInputRef.current?.click()}
              >
                <Upload className="size-3.5" />
                Preview Restore (.json)
              </Button>
            </div>
            {preview && (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="font-medium">Backup from {new Date(preview.exportedAt).toLocaleString()}</p>
                {preview.version === 1 && (
                  <p>Older backups always included preferences. Select sections explicitly. Empty placeholders are ignored.</p>
                )}
                <p role="status">{sections.length
                  ? `Replace existing data with ${sections.join(", ")}. Zero entries clears that section.`
                  : "Select at least one available section above."}</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={!sections.length || restoring} onClick={() => void confirmRestore()}>
                    {restoring ? "Restoring…" : "Replace selected data"}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={restoring} onClick={() => setPreview(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
            {undo && !preview && (
              <div className="space-y-2">
                <p>Previous data is available until you close this panel or restore again.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => exportBackup(undo, "before-restore")}>
                    Download previous data
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    setBackupScope({ ...FULL_BACKUP_SCOPE });
                    setPreview(undo);
                  }}>
                    Preview undo
                  </Button>
                </div>
              </div>
            )}
            {!preview && hasLegacyWorkspace() && (
              <div className="space-y-2">
                <p>Older shared browser data was found. Move it here only if it belongs to you.
                  Sections already saved in this workspace are skipped.</p>
                <Button type="button" size="sm" variant="outline" onClick={() => {
                  try {
                    const count = claimLegacyWorkspace();
                    toast.success(`Moved ${count} workspace sections.`);
                  } catch {
                    toast.error("Some sections could not be moved. Check browser storage.");
                  }
                }}>
                  Move my older data here
                </Button>
              </div>
            )}
          </div>

          {/* LocalStorage Workspace Breakdown Inspector */}
          {storageBreakdown.buckets.length > 0 ? (
            <div className="rounded-lg border border-border bg-elevated/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-fg">Estimated local storage · all workspaces on this browser</span>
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
                      className="grid place-items-center p-1 text-subtle hover:text-danger cursor-pointer"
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
    </LibraryTabs>
  );
}

import { splitMediaLinks } from "@/lib/public-media";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { VirtualRows } from "@/components/virtual-rows";
import { planBulkSelectionToggle } from "@/lib/bulk-selection";
import { readDownloadArchive } from "@/lib/download-archive";
import { transcriptBatchZipFilename } from "@/lib/bulk-output";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowUpDown,
  Bookmark,
  CheckCheck,
  Eye,
  Link2,
  ListPlus,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/youtube";
import type { BulkItem, BulkQualityPreset, BulkQueueOptions } from "@/lib/bulk-download";
import {
  analyzeQueueBreakdown,
  applySmartQueueRule,
  buildQueueDryRunPreview,
  BUILTIN_SMART_QUEUE_RULES,
  estimateQueueBacklog,
  extractYoutubeLinksFromProse,
  filterBulkItems,
  reverseBulkItems,
  sortBulkItems,
  type BulkSortMode,
  type BulkStatusTab,
} from "@/lib/bulk-tools";
import { useQueueSnapshotsStore } from "@/lib/queue-snapshots-store";
import { BulkQueueItem } from "@/components/bulk-queue-item";
import { BulkSettings } from "@/components/bulk-settings";
import { BulkExportMenu } from "@/components/bulk-export-menu";
import { ArchiveManager } from "@/components/archive-manager";

export type BulkViewProps = {
  publicQueue: React.ReactNode;
  ownerId: string;
  persistFailed: boolean;
  inputText: string;
  setInputText: (v: string) => void;
  showOptions: boolean;
  setShowOptions: (v: boolean | ((p: boolean) => boolean)) => void;
  globalPreset: BulkQualityPreset;
  setGlobalPreset: (v: BulkQualityPreset) => void;
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  queueOptions: BulkQueueOptions;
  setQueueOptions: (v: BulkQueueOptions | ((p: BulkQueueOptions) => BulkQueueOptions)) => void;
  expandPlaylists: boolean;
  setExpandPlaylists: (v: boolean) => void;
  playlistLimit: number;
  setPlaylistLimit: (v: number) => void;
  outputTemplate: string;
  setOutputTemplate: (v: string) => void;
  extracted: { totalUnique: number; playlistIds: string[]; videoIds: string[]; channelInputs: string[] };
  loadingLinks: boolean;
  handleLoadLinks: () => void;
  pasteSampleBatch: () => void;
  importFromFile: (file: File) => void;
  items: BulkItem[];
  stats: {
    total: number;
    completed: number;
    failed: number;
    downloading: number;
    pending: number;
    ready: number;
    skipped: number;
    selected: number;
    selectedOutputs: number;
    selectedCompleted: number;
    selectedFailed: number;
    hasSelectedWork: boolean;
    totalProgress: number;
    isAllDone: boolean;
  };
  isProcessing: boolean;
  pausing: boolean;
  drainingAfterCurrent: boolean;
  startQueue: () => void;
  pauseQueue: () => void;
  pauseAfterCurrent: () => void;
  retryFailed: () => void;
  retryFailedWithFallback: () => void;
  dedupeQueue: () => void;
  clearQueue: () => void;
  clearCompleted: () => void;
  removeFailed: () => void;
  showExportMenu: boolean;
  setShowExportMenu: (v: boolean | ((p: boolean) => boolean)) => void;
  copyScript: () => void;
  downloadPowerShell: () => void;
  copyShareBatchLink: () => void;
  copyUrlList: () => void;
  copyJson: () => void;
  downloadM3u8: () => void;
  downloadCsv: () => void;
  onSelectSingleVideo?: (url: string) => void;
  removeItem: (id: string) => void;
  redownloadItem: (id: string) => void;
  changeItemPreset: (id: string, preset: BulkQualityPreset) => void;
  renameItemFilename: (id: string, customFilename: string | null) => void;
  loadSnapshotIds: (videoIds: string[], preset: BulkQualityPreset) => void;
  applyPresetToSelected: (preset: BulkQualityPreset) => void;
  toggleItemSelected: (ids: Set<string>, selected: boolean) => void;
  selectAllItems: (selected: boolean) => void;
  invertSelection: () => void;
  selectRange: (expr: string) => void;
  moveItem: (id: string, direction: "up" | "down") => void;
};

export function BulkView({
  publicQueue,
  ownerId,
  persistFailed,
  inputText,
  setInputText,
  showOptions,
  setShowOptions,
  globalPreset,
  setGlobalPreset,
  mutate,
  queueOptions,
  setQueueOptions,
  expandPlaylists,
  setExpandPlaylists,
  playlistLimit,
  setPlaylistLimit,
  outputTemplate,
  setOutputTemplate,
  extracted,
  loadingLinks,
  handleLoadLinks,
  pasteSampleBatch,
  importFromFile,
  items,
  stats,
  isProcessing,
  pausing,
  drainingAfterCurrent,
  startQueue,
  pauseQueue,
  pauseAfterCurrent,
  retryFailed,
  retryFailedWithFallback,
  dedupeQueue,
  clearQueue,
  clearCompleted,
  removeFailed,
  showExportMenu,
  setShowExportMenu,
  copyScript,
  downloadPowerShell,
  copyShareBatchLink,
  copyUrlList,
  copyJson,
  downloadM3u8,
  downloadCsv,
  onSelectSingleVideo,
  removeItem,
  redownloadItem,
  changeItemPreset,
  renameItemFilename,
  loadSnapshotIds,
  applyPresetToSelected,
  toggleItemSelected,
  selectAllItems,
  invertSelection,
  selectRange,
  moveItem,
}: BulkViewProps) {
  const [showArchive, setShowArchive] = useState(false);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [showDryRun, setShowDryRun] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [customRulePattern, setCustomRulePattern] = useState("");
  const [customRulePreset, setCustomRulePreset] = useState<BulkQualityPreset | "deselect">("audio");
  const [snapshotName, setSnapshotName] = useState("");
  const [queueSearch, setQueueSearch] = useState("");
  const [hideShorts, setHideShorts] = useState(false);
  const [minMinInput, setMinMinInput] = useState("");
  const [titleRegex, setTitleRegex] = useState("");
  const [statusTab, setStatusTab] = useState<BulkStatusTab>("all");
  const [sortMode, setSortMode] = useState<BulkSortMode>("manual");
  const [rangeInput, setRangeInput] = useState("");
  const [bulkPresetChoice, setBulkPresetChoice] = useState<BulkQualityPreset>(globalPreset);
  const [dragOver, setDragOver] = useState(false);
  const [checkLinks, setCheckLinks] = useState(false);
  const linksId = useId();
  const linksRef = useRef<HTMLTextAreaElement>(null);
  const collections = extracted.playlistIds.length + extracted.channelInputs.length;
  const hasLinks = extracted.totalUnique > 0 || collections > 0;
  const invalidLinks = checkLinks && !!inputText.trim() && !hasLinks;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const snapshots = useQueueSnapshotsStore((s) => s.snapshots);
  const saveSnapshot = useQueueSnapshotsStore((s) => s.saveSnapshot);
  const removeSnapshot = useQueueSnapshotsStore((s) => s.removeSnapshot);

  const visibleItems = useMemo(() => {
    const minMinutes = Number(minMinInput);
    const filtered = filterBulkItems(items, {
      query: queueSearch,
      status: statusTab,
      hideShorts,
      minDurationSec: Number.isFinite(minMinutes) && minMinutes > 0 ? minMinutes * 60 : null,
      titleRegex,
    });
    return sortBulkItems(filtered, sortMode);
  }, [items, queueSearch, statusTab, hideShorts, minMinInput, titleRegex, sortMode]);

  const anchor = useRef<string | null>(null);
  useEffect(() => {
    if (anchor.current && !visibleItems.some((item) => item.id === anchor.current)) anchor.current = null;
  }, [visibleItems]);

  const dryRunRows = useMemo(
    () => showDryRun ? buildQueueDryRunPreview(items, outputTemplate, queueOptions.sanitizationMode, readDownloadArchive(ownerId)) : [],
    [showDryRun, items, outputTemplate, queueOptions.sanitizationMode, ownerId],
  );
  const transcriptCount = dryRunRows.filter((row) => !row.willSkip && row.preset === "transcript").length;
  const backlog = useMemo(() => estimateQueueBacklog(items), [items]);
  const breakdown = useMemo(() => analyzeQueueBreakdown(items), [items]);
  const indexById = useMemo(() => new Map(items.map((item, i) => [item.id, i])), [items]);
  const canReorder =
    sortMode === "manual" && statusTab === "all" && !queueSearch.trim() && !hideShorts && !minMinInput.trim() && !titleRegex.trim();

  const tabs: Array<{ id: BulkStatusTab; label: string; count: number }> = [
    { id: "all", label: "All", count: stats.total },
    { id: "pending", label: "Pending", count: stats.pending + stats.ready },
    { id: "active", label: "Active", count: stats.downloading },
    { id: "completed", label: "Done", count: stats.completed },
    { id: "failed", label: "Failed", count: stats.failed },
    { id: "skipped", label: "Skipped", count: stats.skipped },
  ];

  return (
    <div className="w-full space-y-6">
      <div className="rounded-2xl border border-border bg-card/70 backdrop-blur-md p-4 sm:p-5 shadow-sm [&_button]:max-w-full [&_button]:whitespace-normal pointer-coarse:[&_button]:min-h-[44px]">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-fg">
          <ListPlus className="size-5 shrink-0 text-accent" />
          <label htmlFor={linksId}>Video links to queue</label>
        </h2>
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (isProcessing || loadingLinks) return;
            if (!hasLinks) {
              setCheckLinks(true);
              linksRef.current?.focus();
              return;
            }
            setCheckLinks(false);
            handleLoadLinks();
          }}
        >
          <div
            className="relative"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              setCheckLinks(true);
              const file = e.dataTransfer.files?.[0];
              if (file) {
                importFromFile(file);
                return;
              }
              const droppedText = e.dataTransfer.getData("text/plain");
              if (droppedText) setInputText(inputText ? `${inputText}\n${droppedText}` : droppedText);
            }}
          >
            <textarea
              id={linksId}
              ref={linksRef}
              rows={4}
              autoCorrect="off"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalidLinks}
              aria-describedby={linksId + "-feedback"}
              value={inputText}
              onChange={(e) => {
                setInputText(e.target.value);
                if (!e.target.value.trim()) setCheckLinks(false);
              }}
              onPaste={() => setCheckLinks(true)}
              onBlur={() => setCheckLinks(!!inputText.trim())}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (!e.repeat) e.currentTarget.form?.requestSubmit();
              }}
              placeholder="Paste video, playlist or channel links, or drop a file here…"
              className={cn(
                "block w-full rounded-xl border bg-elevated/80 p-3.5 pr-12 text-xs text-fg font-mono placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent resize-y transition-interactive",
                dragOver ? "border-accent ring-2 ring-accent/40 bg-accent/5" : invalidLinks ? "border-danger" : "border-border",
              )}
            />
            {inputText ? (
              <button
                type="button"
                aria-label="Clear pasted links"
                onClick={() => {
                  setInputText("");
                  setCheckLinks(false);
                  linksRef.current?.focus();
                }}
                className="absolute top-1 right-1 grid size-10 place-items-center text-subtle hover:text-fg pointer-coarse:size-[44px] rounded-md cursor-pointer"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={isProcessing || loadingLinks || !hasLinks}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              title="Add to Queue (Ctrl or ⌘ + Enter)"
              className="gap-1.5 text-xs h-auto min-h-10 py-2"
            >
              <ListPlus className="size-3.5" />
              {loadingLinks ? "Adding to Queue…" : "Add to Queue"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={pasteSampleBatch}
              className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 border-border/80 bg-elevated/70 hover:bg-elevated text-fg"
            >
              Load Sample Batch
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Import links from a file"
              accept=".txt,.csv,.json,.m3u,.m3u8"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setCheckLinks(true);
                  importFromFile(f);
                }
                e.target.value = "";
              }}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 border-border/80 bg-elevated/70 hover:bg-elevated text-fg"
            >
              <Upload className="size-3.5" />
              Import File (.txt/.csv/.json)
            </Button>
            {inputText.trim() ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  const { youtube, links } = splitMediaLinks(inputText);
                  const cleanLinks = [...extractYoutubeLinksFromProse(youtube), ...links];
                  if (!cleanLinks.length) {
                    toast.info("No video URLs found in the pasted text.");
                    return;
                  }
                  setInputText(cleanLinks.join("\n"));
                  toast.success(`Extracted ${cleanLinks.length} clean video URL${cleanLinks.length === 1 ? "" : "s"} from prose.`);
                }}
                className="cursor-pointer gap-1 text-xs h-auto min-h-8 py-1 text-muted hover:text-fg"
                title="Extract clean video URLs out of messy Markdown, emails, HTML, or chat logs"
              >
                <Link2 className="size-3.5" />
                Extract URLs from prose
              </Button>
            ) : null}
          </div>
          <p
            id={linksId + "-feedback"}
            role="status"
            className={cn("text-xs [overflow-wrap:anywhere] empty:sr-only", invalidLinks ? "text-danger" : "text-muted")}
          >
            {invalidLinks ? (
              <>Enter a video link, YouTube playlist or channel, for example <code>https://youtu.be/jNQXAC9IVRw</code>.</>
            ) : hasLinks ? (
              [
                extracted.totalUnique && `${extracted.totalUnique} video${extracted.totalUnique === 1 ? "" : "s"}`,
                collections && `${collections} collection${collections === 1 ? "" : "s"}`,
              ].filter(Boolean).join(" + ") + " detected"
            ) : null}
          </p>
        </form>
        {publicQueue}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={showSnapshots}
            onClick={() => setShowSnapshots((v) => !v)}
            className="text-xs cursor-pointer gap-1.5"
          >
            <Bookmark className="size-3.5" />
            Saved lists ({snapshots.length})
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={showArchive}
            onClick={() => setShowArchive((v) => !v)}
            className="text-xs cursor-pointer gap-1.5"
          >
            <Archive className="size-3.5" />
            Archive
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={showOptions}
            onClick={() => setShowOptions(!showOptions)}
            className="text-xs cursor-pointer gap-1.5"
          >
            <Sliders className="size-3.5" />
            Queue Settings
          </Button>
        </div>

        {/* Named Queue Snapshots Drawer */}
        {showSnapshots ? (
          <fieldset disabled={isProcessing} className="mt-3 min-w-0 rounded-xl border border-border bg-elevated/40 p-3 space-y-2.5 text-xs">
            <p>Saved lists keep video IDs and the global preset. Only your active queue retains custom names, selections and per-video settings.</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!items.length) return;
                const titles: Record<string, string> = {};
                for (const it of items) if (it.title) titles[it.id] = it.title;
                const saved = saveSnapshot({
                  name: snapshotName || `Queue (${items.length})`,
                  preset: globalPreset,
                  videoIds: items.map((i) => i.id),
                  titles,
                });
                if (!saved) {
                  toast.error("Could not save the list. Check browser storage and try again.");
                  return;
                }
                setSnapshotName("");
                toast.success("Saved video list.");
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={snapshotName}
                onChange={(e) => setSnapshotName(e.target.value)}
                placeholder="Name this video list…"
                aria-label="Video list name"
                className="h-7 flex-auto basis-44 min-w-0 rounded border border-border bg-surface px-2 text-xs text-fg"
              />
              <Button type="submit" disabled={!items.length} size="sm" variant="secondary" className="h-7 text-[11px]">
                Save List ({items.length})
              </Button>
            </form>
            {snapshots.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => loadSnapshotIds(snap.videoIds, snap.preset)}
                      className="min-w-0 [overflow-wrap:anywhere] font-medium text-fg hover:text-accent cursor-pointer"
                      title={`Load ${snap.videoIds.length} video(s)`}
                    >
                      {snap.name} <span className="font-mono text-subtle">({snap.videoIds.length})</span>
                    </button>
                    <ConfirmAction question={`Delete the saved queue “${snap.name}”?`} onConfirm={() => removeSnapshot(snap.id)}>
                      <button
                        type="button"
                        aria-label={`Delete snapshot ${snap.name}`}
                        className="grid shrink-0 place-items-center text-subtle hover:text-danger cursor-pointer pointer-coarse:min-w-[44px]"
                      >
                        <X className="size-3" />
                      </button>
                    </ConfirmAction>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-subtle">No saved video lists yet.</p>
            )}
          </fieldset>
        ) : null}

        {showArchive ? <ArchiveManager ownerId={ownerId} onClose={() => setShowArchive(false)} /> : null}

        {showOptions ? (
          <fieldset className="min-w-0" disabled={isProcessing}>
            <BulkSettings
              globalPreset={globalPreset}
              setGlobalPreset={setGlobalPreset}
              mutate={mutate}
              queueOptions={queueOptions}
              setQueueOptions={setQueueOptions}
              expandPlaylists={expandPlaylists}
              setExpandPlaylists={setExpandPlaylists}
              playlistLimit={playlistLimit}
              setPlaylistLimit={setPlaylistLimit}
              outputTemplate={outputTemplate}
              setOutputTemplate={setOutputTemplate}
              sampleItem={items[0]}
            />
          </fieldset>
        ) : null}
      </div>

      {persistFailed && (
        <p role="alert" className="rounded-lg border border-danger/40 p-3 text-sm text-danger">
          This queue could not be saved. Free browser storage or export your queue as JSON before leaving.
        </p>
      )}
      {/* Queue Section */}
      {items.length > 0 ? (
        <div className="rounded-2xl border border-border bg-card/70 backdrop-blur-md shadow-sm">
          {/* Queue Header & Action Bar */}
          <div className="rounded-t-2xl p-4 sm:p-5 border-b border-border space-y-3 bg-elevated/40 pointer-coarse:[&_button]:min-h-[44px] pointer-coarse:[&_select]:min-h-[44px] pointer-coarse:[&_input:not([type=checkbox])]:min-h-[44px]">
            <div className="space-y-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-fg">Download Queue</h3>
                  <Badge variant="outline" className="font-mono text-xs">
                    {stats.selectedCompleted} / {stats.selectedOutputs} selected outputs finished
                  </Badge>
                  {backlog.remainingCount > 0 ? (
                    <Badge variant="outline" className="font-mono text-[11px] text-muted border-border/80">
                      ~{backlog.estimatedMb >= 1024 ? `${(backlog.estimatedMb / 1024).toFixed(2)} GB` : `${backlog.estimatedMb.toFixed(0)} MB`}
                      {backlog.totalDurationSec > 0 ? ` · ${formatDuration(backlog.totalDurationSec)}` : ""}
                    </Badge>
                  ) : null}
                  {stats.downloading > 0 ? (
                    <Badge variant="default" className="bg-accent text-accent-fg text-xs animate-pulse">
                      {stats.downloading} Active
                    </Badge>
                  ) : null}
                </div>

                {/* Overall Progress Bar */}
                <div className="flex items-center gap-3 mt-2 w-full">
                  <div
                    role="progressbar"
                    aria-label="Batch download progress"
                    aria-valuenow={stats.totalProgress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="flex-1 h-2 rounded-full bg-border overflow-hidden"
                  >
                    <div
                      className="h-full bg-accent origin-left transition-transform duration-300 ease-out"
                      style={{ transform: `scaleX(${stats.totalProgress / 100})` }}
                    />
                  </div>
                  <span className="text-[11px] font-mono text-muted">{stats.totalProgress}%</span>
                </div>
              </div>

              {/* Action Buttons */}
              <div
                role="group"
                aria-label="Queue actions"
                className="flex flex-wrap items-center gap-2 [&_button]:max-w-full [&_button]:whitespace-normal"
              >
                {isProcessing ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={pauseQueue}
                      disabled={pausing}
                      className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 text-warn border-warn/30 hover:bg-warn/10"
                    >
                      <Pause className="size-3.5" />
                      {pausing ? "Pausing…" : "Pause now"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={pauseAfterCurrent}
                      disabled={drainingAfterCurrent || pausing}
                      className="cursor-pointer gap-1 text-xs h-auto min-h-8 py-1 text-muted hover:text-fg"
                      title="Finish currently downloading item, then pause cleanly"
                    >
                      {drainingAfterCurrent ? "Pausing after current…" : "Pause after current"}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    onClick={startQueue}
                    disabled={!stats.hasSelectedWork}
                    className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 bg-accent text-accent-fg hover:bg-accent/90"
                  >
                    <Play className="size-3.5" />
                    {stats.selectedCompleted > 0 ? "Resume Selected" : "Start Selected Downloads"}
                  </Button>
                )}

                {!isProcessing && stats.selectedFailed > 0 ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={retryFailed}
                      className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 text-danger border-danger/30 hover:bg-danger/10"
                    >
                      <RefreshCw className="size-3.5" />
                      Retry ({stats.selectedFailed})
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={retryFailedWithFallback}
                      className="cursor-pointer text-xs h-auto min-h-8 py-1 text-warn border-warn/30 hover:bg-warn/10"
                      title="Step down 4K→1080p→720p→360p and retry failed rows"
                    >
                      Retry Lower Quality
                    </Button>
                  </>
                ) : null}

                <Button
                  size="sm"
                  variant={showDryRun ? "secondary" : "outline"}
                  aria-expanded={showDryRun}
                  onClick={() => setShowDryRun((v) => !v)}
                  className="cursor-pointer gap-1 text-xs h-auto min-h-8 py-1"
                  title="Preview exact resolved filenames & archive skips before downloading"
                >
                  <Eye className="size-3.5" />
                  Dry Run
                </Button>

                <BulkExportMenu
                  selected={stats.selected}
                  open={showExportMenu}
                  setOpen={setShowExportMenu}
                  onScript={copyScript}
                  onPowerShell={downloadPowerShell}
                  onShareLink={copyShareBatchLink}
                  onUrls={copyUrlList}
                  onJson={copyJson}
                  onM3u8={downloadM3u8}
                  onCsv={downloadCsv}
                />

                {stats.completed > 0 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isProcessing}
                    onClick={clearCompleted}
                    className="cursor-pointer gap-1 text-xs h-auto min-h-8 py-1 text-subtle hover:text-fg"
                    title="Remove completed rows from queue"
                  >
                    <CheckCheck className="size-3.5" />
                    Clear Done
                  </Button>
                ) : null}

                <Button
                  size="sm"
                  variant="ghost"
                  onClick={clearQueue}
                  className="cursor-pointer gap-1.5 text-xs h-auto min-h-8 py-1 text-subtle hover:text-danger hover:bg-danger/10"
                >
                  <Trash2 className="size-3.5" />
                  Clear
                </Button>
              </div>
            </div>

            {/* Filter Tabs + Search + Sort */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
              <div className="flex flex-wrap items-center gap-1">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={statusTab === t.id}
                    onClick={() => setStatusTab(t.id)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors cursor-pointer",
                      statusTab === t.id
                        ? "border-accent/50 bg-accent/15 text-accent font-medium"
                        : "border-border bg-surface/60 text-muted hover:text-fg",
                    )}
                  >
                    {t.label} <span className="opacity-70">{t.count}</span>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1 text-[11px] text-muted cursor-pointer pointer-coarse:min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={hideShorts}
                    onChange={(e) => setHideShorts(e.target.checked)}
                    className="accent-accent"
                  />
                  Hide Shorts
                </label>
                <input
                  type="number"
                  min={0}
                  value={minMinInput}
                  onChange={(e) => setMinMinInput(e.target.value)}
                  placeholder="Min min"
                  aria-label="Minimum duration in minutes"
                  className="h-7 w-20 rounded-lg border border-border bg-surface px-2 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <input
                  type="text"
                  value={titleRegex}
                  onChange={(e) => setTitleRegex(e.target.value)}
                  placeholder="/regex/"
                  aria-label="Filter title by regular expression"
                  className="h-7 w-24 rounded-lg border border-border bg-surface px-2 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-subtle" />
                  <input
                    type="text"
                    value={queueSearch}
                    onChange={(e) => setQueueSearch(e.target.value)}
                    placeholder="Filter queue…"
                    aria-label="Filter queue items"
                    className="h-7 w-36 rounded-lg border border-border bg-surface pl-7 pr-2 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
                <select
                  aria-label="Sort queue items"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as BulkSortMode)}
                  className="h-7 rounded-lg border border-border bg-surface px-2 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="manual">Manual order</option>
                  <option value="title">Title A–Z</option>
                  <option value="author">Channel A–Z</option>
                  <option value="duration-desc">Longest first</option>
                  <option value="duration-asc">Shortest first</option>
                  <option value="status">By status</option>
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant={showRules ? "secondary" : "ghost"}
                  aria-expanded={showRules}
                  onClick={() => setShowRules((v) => !v)}
                  className="h-7 px-2 text-[11px] text-muted hover:text-fg"
                  title="Smart Queue Auto-Rules Engine"
                >
                  <Wand2 className="size-3 mr-1" />
                  Auto-Rules
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    mutate((prev) => reverseBulkItems(prev));
                    toast.success("Reversed queue order.");
                  }}
                  className="h-7 px-2 text-[11px] text-muted hover:text-fg"
                  title="Reverse queue order (oldest-first ↔ newest-first)"
                >
                  <ArrowUpDown className="size-3 mr-1" />
                  Reverse
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={dedupeQueue}
                  className="h-7 px-2 text-[11px] text-muted hover:text-fg"
                  title="Remove duplicate video IDs"
                >
                  <Sparkles className="size-3 mr-1" />
                  Dedupe
                </Button>
              </div>
            </div>

            <fieldset disabled={isProcessing} className="min-w-0 space-y-3">
            {/* Smart Queue Auto-Rules Engine + Failure Breakdown Drawer */}
            {showRules || stats.failed > 0 ? (
              <div className="rounded-xl border border-border bg-elevated/40 p-3 space-y-2.5 text-xs">
                {showRules ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                        Smart Auto-Rules Engine
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {BUILTIN_SMART_QUEUE_RULES.map((rule) => (
                          <button
                            key={rule.id}
                            type="button"
                            onClick={() => {
                              let matched = 0;
                              mutate((prev) => {
                                const res = applySmartQueueRule(prev, rule);
                                matched = res.affectedCount;
                                return res.items;
                              });
                              toast.success(
                                matched > 0
                                  ? `Rule "${rule.label}" updated ${matched} item${matched === 1 ? "" : "s"}.`
                                  : `No pending items matched "${rule.label}".`,
                              );
                            }}
                            className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] text-fg hover:border-accent/40 cursor-pointer"
                          >
                            {rule.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!customRulePattern.trim()) return;
                        let matched = 0;
                        const action =
                          customRulePreset === "deselect"
                            ? ({ type: "deselect" } as const)
                            : ({ type: "preset", preset: customRulePreset } as const);
                        mutate((prev) => {
                          const res = applySmartQueueRule(prev, {
                            id: "custom",
                            label: customRulePattern,
                            condition: "regex",
                            pattern: customRulePattern,
                            action,
                          });
                          matched = res.affectedCount;
                          return res.items;
                        });
                        toast.success(`Custom rule updated ${matched} queue item${matched === 1 ? "" : "s"}.`);
                      }}
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={customRulePattern}
                        onChange={(e) => setCustomRulePattern(e.target.value)}
                        placeholder="Custom title/channel regex (e.g. podcast|interview)…"
                        aria-label="Custom queue rule regex"
                        className="h-7 flex-auto basis-44 min-w-0 rounded border border-border bg-surface px-2 font-mono text-[11px] text-fg"
                      />
                      <select
                        aria-label="Custom rule action"
                        value={customRulePreset}
                        onChange={(e) => setCustomRulePreset(e.target.value as BulkQualityPreset | "deselect")}
                        className="h-7 max-w-full rounded border border-border bg-surface px-1.5 font-mono text-[11px] text-fg"
                      >
                        <option value="audio">→ Audio Only</option>
                        <option value="720p">→ 720p HD</option>
                        <option value="1080p">→ 1080p</option>
                        <option value="4k">→ 4K UHD</option>
                        <option value="transcript">→ Subtitles Only</option>
                        <option value="deselect">→ Deselect</option>
                      </select>
                      <Button type="submit" size="sm" variant="secondary" className="h-7 text-[11px]">
                        Apply rule
                      </Button>
                    </form>
                  </div>
                ) : null}

                {/* Preset distribution + categorized failure diagnostics */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-muted border-t border-border/50 pt-2">
                  <span>
                    Presets:{" "}
                    {Object.entries(breakdown.byPreset)
                      .map(([k, v]) => `${k.toUpperCase()} (${v})`)
                      .join(" · ")}
                  </span>
                  {breakdown.topAuthors.length > 0 ? (
                    <span className="truncate">
                      Top: {breakdown.topAuthors.slice(0, 3).map((a) => `${a.author} (${a.count})`).join(", ")}
                    </span>
                  ) : null}
                  {stats.failed > 0 ? (
                    <span className="text-danger">
                      Failures:
                      {breakdown.rateLimit ? ` ${breakdown.rateLimit} rate-limit` : ""}
                      {breakdown.authOrAge ? ` ${breakdown.authOrAge} auth/age` : ""}
                      {breakdown.unavailable ? ` ${breakdown.unavailable} unavailable` : ""}
                      {breakdown.network ? ` ${breakdown.network} network` : ""}
                      {breakdown.other ? ` ${breakdown.other} other` : ""}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Pre-Flight Dry-Run Preview Drawer */}
            {showDryRun ? (
              <div className="rounded-xl border border-border bg-elevated/40 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                    Dry-Run Pre-Flight Preview ({dryRunRows.filter((r) => !r.willSkip).length} will download · {dryRunRows.filter((r) => r.willSkip).length} skipped)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowDryRun(false)}
                    className="text-[11px] text-subtle hover:text-fg cursor-pointer"
                  >
                    Hide
                  </button>
                </div>
                {transcriptCount > 1 ? (
                  <p>Transcript ZIPs are grouped into {transcriptBatchZipFilename()} when they fit in memory.
                    Larger batches and single successful exports save separately.</p>
                ) : null}
                <p className="text-subtle">Estimated names may change after metadata resolves. Missing template fields are omitted.
                  A different delivered container changes the file extension.</p>
                <VirtualRows
                  items={dryRunRows}
                  getKey={(row) => row.id}
                  estimateSize={24}
                  gap={0}
                  className="max-h-40 overflow-y-auto font-mono text-[11px]"
                  renderRow={(row) => (
                    <div key={row.id} className="flex items-center justify-between gap-2 py-1">
                      <span className={cn("truncate", row.willSkip ? "text-subtle line-through" : "text-fg")}>
                        {row.estimatedName ? "Estimated · " : ""}{row.resolvedFilename}
                      </span>
                      <span className="shrink-0 text-[10px] text-muted">
                        {row.reason ?? `${row.preset.toUpperCase()}${row.estimatedMb != null ? ` · ~${row.estimatedMb} MB` : ""}`}
                      </span>
                    </div>
                  )}
                />
              </div>
            ) : null}

            {/* Selection, Range Picker & Apply-Preset-to-Selected Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-subtle">
                  {stats.selected}/{stats.total} selected
                </span>
                <button
                  type="button"
                  onClick={() => selectAllItems(true)}
                  className="font-medium text-accent hover:underline cursor-pointer"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => selectAllItems(false)}
                  className="font-medium text-accent hover:underline cursor-pointer"
                >
                  Select none
                </button>
                <button
                  type="button"
                  onClick={invertSelection}
                  className="font-medium text-accent hover:underline cursor-pointer"
                >
                  Invert
                </button>
                {stats.failed > 0 ? (
                  <button
                    type="button"
                    onClick={removeFailed}
                    className="font-medium text-danger hover:underline cursor-pointer"
                  >
                    Remove failed
                  </button>
                ) : null}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (rangeInput.trim()) selectRange(rangeInput);
                  }}
                  className="inline-flex max-w-full flex-wrap items-center gap-1"
                >
                  <input
                    type="text"
                    value={rangeInput}
                    onChange={(e) => setRangeInput(e.target.value)}
                    placeholder="Range: 1-10, 15, odd"
                    aria-label="Select item range"
                    className="h-6 w-32 rounded border border-border bg-surface px-1.5 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                  <button
                    type="submit"
                    className="h-6 rounded border border-border bg-elevated px-2 text-[10px] text-fg hover:border-accent/40 cursor-pointer"
                  >
                    Select range
                  </button>
                </form>
              </div>

              <div className="flex max-w-full flex-wrap items-center gap-1.5">
                <select
                  aria-label="Batch preset for selected items"
                  value={bulkPresetChoice}
                  onChange={(e) => setBulkPresetChoice(e.target.value as BulkQualityPreset)}
                  className="h-6 rounded border border-border bg-surface px-1.5 text-[11px] text-fg"
                >
                  <option value="4k">4K</option>
                  <option value="1080p">1080p</option>
                  <option value="720p">720p</option>
                  <option value="360p">360p</option>
                  <option value="audio">Audio</option>
                  <option value="transcript">Subs (ZIP)</option>
                </select>
                <button
                  type="button"
                  disabled={stats.selected === 0}
                  onClick={() => applyPresetToSelected(bulkPresetChoice)}
                  className="h-6 rounded border border-border bg-elevated px-2 text-[11px] text-fg hover:border-accent/40 disabled:opacity-40 cursor-pointer"
                >
                  Apply to selected
                </button>
              </div>
            </div>
            </fieldset>
          </div>

          {/* Queue Item List */}
          <fieldset disabled={isProcessing} className="min-w-0 p-2 sm:p-3">
            {visibleItems.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted">No queue items match that filter.</p>
            ) : (
              <VirtualRows
                items={visibleItems}
                getKey={(item) => item.id}
                estimateSize={88}
                gap={4}
                className="max-h-[460px] overflow-y-auto overscroll-contain"
                renderRow={(item) => {
                  const origIdx = indexById.get(item.id) ?? 0;
                  return (
                    <BulkQueueItem
                      key={item.id}
                      item={item}
                      index={origIdx}
                      totalCount={items.length}
                      canReorder={canReorder}
                      onMove={moveItem}
                      onOpen={onSelectSingleVideo}
                      onRemove={removeItem}
                      onRedownload={redownloadItem}
                      onPresetChange={changeItemPreset}
                      onRenameFilename={renameItemFilename}
                      onToggleSelect={(id, _index, shift) => {
                        const plan = planBulkSelectionToggle(visibleItems, id, shift, anchor.current);
                        if (!plan) return;
                        anchor.current = id;
                        toggleItemSelected(plan.ids, plan.selected);
                      }}
                    />
                  );
                }}
              />
            )}
          </fieldset>
        </div>
      ) : null}
    </div>
  );
}

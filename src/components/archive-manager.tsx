import { ConfirmAction } from "@/components/ui/confirm-action";
import { useEffect, useMemo, useRef, useState } from "react";
import { Archive, Download, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { mediaCacheScope } from "@/lib/media-cache-owner";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { downloadTextFile } from "@/lib/download-file";
import {
  downloadArchiveStorageKey,
  exportArchiveAsCsv,
  exportArchiveAsJson,
  exportArchiveAsYtdlpText,
  importUrlsIntoArchive,
  importYtdlpArchiveText,
  readDownloadArchive,
  removeDownloadArchiveEntry,
  updateDownloadArchive,
  type DownloadArchive,
} from "@/lib/download-archive";

export function ArchiveManager(props: { ownerId: string; onClose?: () => void }) {
  return <OwnerArchiveManager key={props.ownerId} {...props} />;
}

function OwnerArchiveManager(props: { ownerId: string; onClose?: () => void }) {
  const [archive, setArchive] = useState<DownloadArchive>(() => readDownloadArchive(props.ownerId));
  const [query, setQuery] = useState("");
  const [presetFilter, setPresetFilter] = useState("all");
  const [showSeeder, setShowSeeder] = useState(false);
  const [seedText, setSeedText] = useState("");
  const [seedPreset, setSeedPreset] = useState("1080p");
  const fileRef = useRef<HTMLInputElement>(null);

  const presetOptions = useMemo(() => {
    const set = new Set<string>();
    for (const e of Object.values(archive.entries)) set.add(e.presetId);
    return [...set].sort();
  }, [archive]);

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.entries(archive.entries)
      .sort((a, b) => b[1].downloadedAt - a[1].downloadedAt)
      .filter(([, e]) => {
        if (presetFilter !== "all" && e.presetId !== presetFilter) return false;
        if (!q) return true;
        return (
          e.videoId.toLowerCase().includes(q) ||
          (e.title ?? "").toLowerCase().includes(q) ||
          (e.filename ?? "").toLowerCase().includes(q) ||
          e.presetId.toLowerCase().includes(q)
        );
      });
  }, [archive, query, presetFilter]);

  const totalCount = Object.keys(archive.entries).length;

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === downloadArchiveStorageKey(props.ownerId)) setArchive(readDownloadArchive(props.ownerId));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [props.ownerId]);

  async function persist(update: (current: DownloadArchive) => DownloadArchive) {
    const scope = mediaCacheScope();
    const active = () => fileRef.current && scope === mediaCacheScope() && scope.owner === props.ownerId;
    const next = await updateDownloadArchive(props.ownerId, (current) => active() ? update(current) : current);
    if (!active()) return false;
    if (!next) {
      toast.error("Could not save the duplicate archive. Check browser storage and try again.");
      return false;
    }
    setArchive(next);
    return true;
  }

  async function importEntries(importer: (current: DownloadArchive) => { archive: DownloadArchive; added: number }) {
    let added = 0;
    const ok = await persist((current) => {
      const result = importer(current);
      added = result.added;
      return result.archive;
    });
    if (!ok) return false;
    if (!added) {
      toast.info("No new video IDs found.");
      return false;
    }
    toast.success(`Added ${added} video ID${added === 1 ? "" : "s"} to the duplicate archive.`);
    return true;
  }

  async function handleImportFile(file: File) {
    const scope = mediaCacheScope();
    try {
      const text = await file.text();
      if (fileRef.current && scope === mediaCacheScope()) {
        await importEntries((current) => importYtdlpArchiveText(current, text));
      }
    } catch {
      if (fileRef.current && scope === mediaCacheScope()) toast.error("Could not read the archive file.");
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-border bg-elevated/50 p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Archive className="size-4 text-accent" />
          <span className="font-semibold text-fg">Duplicate Archive Manager</span>
          <span className="rounded-full bg-surface px-2 py-0.5 font-mono text-[10px] text-muted">
            {totalCount} recorded
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.log"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => fileRef.current?.click()}
          >
            <Upload className="size-3" />
            Import yt-dlp archive.txt
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => setShowSeeder((v) => !v)}
          >
            <Plus className="size-3" />
            Pre-seed URLs
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            disabled={totalCount === 0}
            onClick={() => {
              downloadTextFile(exportArchiveAsYtdlpText(archive), "velo-download-archive.txt");
              toast.success("Exported yt-dlp compatible archive.txt");
            }}
          >
            <Download className="size-3" />
            .TXT
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            disabled={totalCount === 0}
            onClick={() => {
              downloadTextFile(exportArchiveAsCsv(archive), "velo-download-archive.csv", "text/csv;charset=utf-8");
              toast.success("Exported archive CSV.");
            }}
          >
            .CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            disabled={totalCount === 0}
            onClick={() => {
              downloadTextFile(exportArchiveAsJson(archive), "velo-download-archive.json", "application/json;charset=utf-8");
              toast.success("Exported archive JSON.");
            }}
          >
            .JSON
          </Button>
          <ConfirmAction question="Delete all entries in the duplicate archive? Downloaded files will stay on your device." onConfirm={async () => {
              const saved = await persist((current) => {
                // Clear only entries in the confirmed snapshot. Retain later additions.
                const entries = { ...current.entries };
                for (const [key, entry] of Object.entries(archive.entries)) {
                  if (entries[key]?.downloadedAt === entry.downloadedAt) delete entries[key];
                }
                return { version: 1, entries };
              });
              if (saved) toast.info("Cleared the recorded entries.");
            }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 text-[11px] text-danger hover:bg-danger/10"
              disabled={totalCount === 0}
            >
              <Trash2 className="size-3" />
              Clear all
            </Button>
          </ConfirmAction>
          {props.onClose ? (
            <button
              type="button"
              onClick={props.onClose}
              aria-label="Close archive manager"
              className="p-1 text-subtle hover:text-fg cursor-pointer"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {showSeeder ? (
        <div className="rounded-lg border border-border bg-surface/70 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
              Pre-seed already-downloaded URLs / IDs
            </span>
            <select
              aria-label="Seed preset"
              value={seedPreset}
              onChange={(e) => setSeedPreset(e.target.value)}
              className="h-6 rounded border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
            >
              {["4k", "1080p", "720p", "360p", "audio", "transcript"].map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <textarea
            rows={2}
            value={seedText}
            onChange={(e) => setSeedText(e.target.value)}
            placeholder="Paste YouTube URLs or 11-char IDs to mark as already downloaded…"
            aria-label="URLs to pre-seed into archive"
            className="w-full rounded border border-border bg-elevated p-2 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="sm" className="h-7 text-[11px]" onClick={() => setShowSeeder(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-[11px]"
              disabled={!seedText.trim()}
              onClick={async () => {
                if (await importEntries((current) => importUrlsIntoArchive(current, seedText, seedPreset))) {
                  setSeedText("");
                  setShowSeeder(false);
                }
              }}
            >
              Add to archive
            </Button>
          </div>
        </div>
      ) : null}

      {totalCount > 0 ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-44">
              <Search className="absolute left-2.5 top-2 size-3.5 text-subtle" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter archived downloads by title, ID, filename, or preset…"
                aria-label="Search download archive"
                className="h-8 w-full rounded-lg border border-border bg-surface pl-8 pr-3 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
            {presetOptions.length > 1 ? (
              <select
                aria-label="Filter archive by preset"
                value={presetFilter}
                onChange={(e) => setPresetFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-surface px-2 font-mono text-xs text-fg"
              >
                <option value="all">All presets</option>
                {presetOptions.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="max-h-52 overflow-y-auto divide-y divide-border/40 rounded-lg border border-border/60 bg-surface/60">
            {entries.slice(0, 120).map(([key, entry]) => (
              <div key={key} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-fg">{entry.title || entry.videoId}</p>
                  <p className="truncate font-mono text-[10px] text-subtle">
                    {entry.videoId} · {entry.presetId}
                    {entry.filename ? ` · ${entry.filename}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void persist((current) =>
                    current.entries[key]?.downloadedAt === entry.downloadedAt
                      ? removeDownloadArchiveEntry(current, key)
                      : current,
                  )}
                  aria-label={`Forget ${entry.videoId} (${entry.presetId})`}
                  className="shrink-0 rounded p-1 text-subtle hover:bg-danger/10 hover:text-danger cursor-pointer"
                  title="Forget entry so this video won't be auto-skipped"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))}
            {entries.length === 0 ? (
              <p className="p-3 text-center text-subtle">No matching archived items.</p>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-subtle">
          Completed bulk downloads are recorded here so re-pasting the same playlist skips already-saved videos automatically.
        </p>
      )}
    </div>
  );
}

import { useState } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, Loader2, Pencil, Play, RotateCcw, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { BulkItem, BulkQualityPreset } from "@/lib/bulk-download";

export function BulkQueueItem(props: {
  item: BulkItem;
  index: number;
  totalCount?: number;
  canReorder?: boolean;
  onMove?: (id: string, direction: "up" | "down") => void;
  onOpen?: (url: string) => void;
  onRemove: (id: string) => void;
  onRedownload?: (id: string) => void;
  onPresetChange?: (id: string, preset: BulkQualityPreset) => void;
  onRenameFilename?: (id: string, customFilename: string | null) => void;
  onToggleSelect?: (id: string, index: number, shiftKey: boolean) => void;
}) {
  const { item, index } = props;
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(item.customFilename ?? "");
  return (
    <div
      className={cn(
        "flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-2.5 rounded-xl transition-colors",
        item.status === "downloading"
          ? "bg-accent/10 border border-accent/30"
          : item.status === "completed"
            ? "bg-success/5 hover:bg-success/10"
            : item.status === "failed"
              ? "bg-danger/5 hover:bg-danger/10"
              : "hover:bg-elevated/60",
        item.selected === false ? "opacity-60" : null,
      )}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <input
          type="checkbox"
          aria-label={`Select ${item.title || item.id} for download`}
          checked={item.selected !== false}
          disabled={item.status === "downloading"}
          onClick={(event) => props.onToggleSelect?.(item.id, index, event.shiftKey)}
          onChange={() => undefined}
          className="size-4 shrink-0 rounded border-border text-accent focus:ring-accent cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
          title="Shift-click another checkbox to select a range"
        />
        <span className="text-[11px] font-mono text-subtle w-5 shrink-0 text-center">{index + 1}</span>
        <div className="relative size-12 rounded-lg overflow-hidden bg-black/40 shrink-0 border border-border/50">
          {item.thumbnail ? (
            <img src={item.thumbnail} alt={item.title || item.id} className="size-full object-cover" loading="lazy" />
          ) : (
            <div className="size-full flex items-center justify-center text-muted">
              <Play className="size-4" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => props.onOpen?.(item.url)}
            className="block max-w-full font-medium text-xs text-fg hover:text-accent cursor-pointer truncate text-left"
          >
            {item.title || `Video ID: ${item.id}`}
          </button>
          <div className="flex items-center gap-2 text-[11px] text-muted mt-0.5 font-mono">
            <span className="truncate">{item.author || "YouTube"}</span>
            {item.durationFormatted ? (
              <>
                <span>·</span>
                <span>{item.durationFormatted}</span>
              </>
            ) : null}
            {item.sizeFormatted ? (
              <>
                <span>·</span>
                <span>{item.sizeFormatted}</span>
              </>
            ) : null}
            {item.customFilename ? (
              <>
                <span>·</span>
                <span className="text-accent truncate max-w-[140px]">↳ {item.customFilename}</span>
              </>
            ) : null}
          </div>
          {editingName && props.onRenameFilename ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                props.onRenameFilename?.(item.id, nameDraft.trim() || null);
                setEditingName(false);
              }}
              className="mt-1 flex flex-wrap items-center gap-1"
            >
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="Custom filename stem (empty = template)…"
                aria-label="Custom filename override"
                autoFocus
                className="h-6 min-w-0 flex-auto basis-full rounded border border-accent/40 bg-surface px-1.5 font-mono text-[10px] text-fg focus:outline-none"
              />
              <button
                type="submit"
                className="h-6 rounded bg-accent px-2 text-[10px] font-medium text-accent-fg cursor-pointer"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingName(false)}
                className="h-6 rounded border border-border px-1.5 text-[10px] text-muted hover:text-fg cursor-pointer"
              >
                Cancel
              </button>
            </form>
          ) : null}
          {item.error ? <p className="text-[11px] text-danger truncate mt-0.5">{item.error}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 sm:max-w-[55%] pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11">
        {props.onRenameFilename && item.status !== "downloading" ? (
          <button
            type="button"
            onClick={() => {
              setNameDraft(item.customFilename ?? "");
              setEditingName((v) => !v);
            }}
            aria-label={`Custom filename for ${item.title || item.id}`}
            title="Set custom output filename for this item"
            className={cn(
              "p-1 rounded hover:bg-elevated cursor-pointer",
              item.customFilename ? "text-accent" : "text-subtle hover:text-fg",
            )}
          >
            <Pencil className="size-3" />
          </button>
        ) : null}
        {props.canReorder && props.onMove ? (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={index === 0}
              onClick={() => props.onMove?.(item.id, "up")}
              aria-label={`Move ${item.title || item.id} up`}
              className="p-1 text-subtle hover:text-fg disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              disabled={props.totalCount != null && index >= props.totalCount - 1}
              onClick={() => props.onMove?.(item.id, "down")}
              aria-label={`Move ${item.title || item.id} down`}
              className="p-1 text-subtle hover:text-fg disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
            >
              <ArrowDown className="size-3" />
            </button>
          </div>
        ) : null}
        {props.onPresetChange ? (
          <select
            aria-label={`Preset for ${item.title || item.id}`}
            value={item.preset}
            disabled={item.status === "downloading" || item.status === "completed"}
            onChange={(event) => props.onPresetChange?.(item.id, event.target.value as BulkQualityPreset)}
            className="h-7 max-w-24 rounded-md border border-border bg-elevated px-1.5 text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
          >
            <option value="4k">4K</option>
            <option value="1080p">1080p</option>
            <option value="720p">720p</option>
            <option value="360p">360p</option>
            <option value="audio">Audio</option>
            <option value="transcript">Subs</option>
          </select>
        ) : null}
        <div className="flex items-center gap-2">
          {item.status === "downloading" ? (
            <div className="flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin text-accent" />
              <span className="text-xs font-mono font-medium text-accent">{item.progress}%</span>
            </div>
          ) : item.status === "completed" ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
              <CheckCircle2 className="size-3.5" />
              Done
            </span>
          ) : item.status === "failed" ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-danger">
              <XCircle className="size-3.5" />
              Failed
            </span>
          ) : item.status === "resolving" ? (
            <span className="inline-flex items-center gap-1 text-xs text-subtle">
              <Loader2 className="size-3 animate-spin" />
              Checking...
            </span>
          ) : item.status === "skipped" ? (
            <span className="inline-flex items-center gap-2">
              <span className="text-xs text-subtle font-mono">
                {item.skipReason === "archive" ? "Already saved" : "Skipped"}
              </span>
              {item.skipReason === "archive" && props.onRedownload ? (
                <button
                  type="button"
                  onClick={() => props.onRedownload?.(item.id)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10 cursor-pointer"
                  title="Queue this video again even though this browser already saved it"
                >
                  <RotateCcw className="size-3" />
                  Redownload
                </button>
              ) : null}
            </span>
          ) : (
            <span className="text-xs text-subtle font-mono">Ready</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => props.onRemove(item.id)}
          disabled={item.status === "downloading"}
          className="text-subtle hover:text-danger p-1 rounded-md cursor-pointer transition-colors disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-subtle"
          title={item.status === "downloading" ? "Pause the queue to remove an active download" : "Remove from queue"}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

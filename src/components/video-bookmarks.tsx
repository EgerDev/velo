import { copyWithNotice } from "@/lib/clipboard";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { useMemo, useState, type FormEvent } from "react";
import {
  Bookmark,
  Check,
  Copy,
  Download,
  ListChecks,
  Pencil,
  Plus,
  Scissors,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import type { Chapter } from "@/lib/chapters";
import {
  BOOKMARK_TAGS,
  bookmarksToClipRanges,
  exportBookmarksAs,
  parseTimestampBookmarkLines,
  useBookmarksStore,
  type BookmarkExportFormat,
  type BookmarkTag,
} from "@/lib/bookmarks-store";
import { parseClockToken } from "@/lib/media-intelligence";
import { downloadTextFile } from "@/lib/download-file";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/youtube";

export function VideoBookmarksPanel(props: {
  videoId: string;
  videoTitle: string;
  durationSec: number | null;
  chapters?: Chapter[];
  onClipAt?: (seconds: number, endSeconds?: number) => void;
}) {
  const all = useBookmarksStore((s) => s.items);
  const add = useBookmarksStore((s) => s.add);
  const addMany = useBookmarksStore((s) => s.addMany);
  const update = useBookmarksStore((s) => s.update);
  const remove = useBookmarksStore((s) => s.remove);
  const clearVideo = useBookmarksStore((s) => s.clearVideo);

  const [timeInput, setTimeInput] = useState("0:00");
  const [noteInput, setNoteInput] = useState("");
  const [tagInput, setTagInput] = useState<BookmarkTag | "">("");
  const [filterTag, setFilterTag] = useState<BookmarkTag | "all">("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTime, setEditTime] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editTag, setEditTag] = useState<BookmarkTag | "">("");
  const [showImport, setShowImport] = useState(false);
  const [importDraft, setImportDraft] = useState("");

  const videoBookmarks = useMemo(
    () => all.filter((b) => b.videoId === props.videoId).sort((a, b) => a.timestampSec - b.timestampSec),
    [all, props.videoId],
  );
  const visibleBookmarks = useMemo(
    () => (filterTag === "all" ? videoBookmarks : videoBookmarks.filter((b) => b.tag === filterTag)),
    [videoBookmarks, filterTag],
  );
  const clipRanges = useMemo(
    () => bookmarksToClipRanges(videoBookmarks, props.durationSec),
    [videoBookmarks, props.durationSec],
  );

  function parseInputTime(raw: string): number | null {
    const trimmed = raw.trim();
    const sec = /^\d+$/.test(trimmed) ? Number(trimmed) : parseClockToken(trimmed);
    if (sec == null || !Number.isFinite(sec) || sec < 0) return null;
    if (props.durationSec && sec > props.durationSec) return null;
    return Math.floor(sec);
  }

  function handleAdd(event: FormEvent) {
    event.preventDefault();
    const sec = parseInputTime(timeInput);
    if (sec == null) {
      toast.error(
        props.durationSec
          ? `Enter a valid timestamp up to ${formatDuration(props.durationSec)} (e.g. 1:30 or 90).`
          : "Enter a valid timestamp like 1:30, 01:02:15, or seconds.",
      );
      return;
    }
    add({
      videoId: props.videoId,
      videoTitle: props.videoTitle,
      timestampSec: sec,
      note: noteInput.trim() || `Moment at ${formatDuration(sec)}`,
      ...(tagInput ? { tag: tagInput } : {}),
    });
    setNoteInput("");
    toast.success(`Bookmarked ${formatDuration(sec)}`);
  }

  function handleSaveEdit(id: string) {
    const sec = parseInputTime(editTime);
    if (sec == null) {
      toast.error("Invalid timestamp for bookmark.");
      return;
    }
    update(id, {
      timestampSec: sec,
      note: editNote.trim() || `Moment at ${formatDuration(sec)}`,
      tag: editTag || undefined,
    });
    setEditingId(null);
    toast.success("Updated bookmark.");
  }

  function handleImportChapters() {
    if (!props.chapters?.length) return;
    const count = addMany(
      props.chapters.map((ch) => ({
        videoId: props.videoId,
        videoTitle: props.videoTitle,
        timestampSec: ch.start,
        note: ch.title,
        tag: "research" as const,
      })),
    );
    toast.success(count > 0 ? `Imported ${count} chapter${count === 1 ? "" : "s"} as bookmarks.` : "All chapters are already bookmarked.");
  }

  function handleBulkPasteImport() {
    const parsed = parseTimestampBookmarkLines(importDraft, props.durationSec);
    if (parsed.length === 0) {
      toast.error("No valid timestamps found. Example: 01:23 Key quote");
      return;
    }
    const count = addMany(
      parsed.map((p) => ({
        videoId: props.videoId,
        videoTitle: props.videoTitle,
        timestampSec: p.timestampSec,
        note: p.note,
        ...(tagInput ? { tag: tagInput } : {}),
      })),
    );
    setImportDraft("");
    setShowImport(false);
    toast.success(`Imported ${count} bookmark${count === 1 ? "" : "s"}.`);
  }

  function handleExport(format: BookmarkExportFormat, copyOnly = false) {
    const out = exportBookmarksAs(props.videoTitle, props.videoId, videoBookmarks, format);
    if (copyOnly) {
      void copyWithNotice(out.content, `Copied bookmarks (${format.toUpperCase()}).`);
    } else {
      downloadTextFile(out.content, `${props.videoId}-bookmarks.${out.ext}`, out.mime);
      toast.success(`Saved ${props.videoId}-bookmarks.${out.ext}`);
    }
  }

  return (
    <div className="space-y-3">
      <form onSubmit={handleAdd} className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={timeInput}
            onChange={(e) => setTimeInput(e.target.value)}
            placeholder="0:00"
            aria-label="Bookmark timestamp"
            className="h-9 w-full rounded-lg border border-border bg-elevated px-2.5 font-mono text-xs text-fg sm:w-24 focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <input
            type="text"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder="Add a timestamped note or quote…"
            aria-label="Bookmark note"
            className="h-9 flex-1 rounded-lg border border-border bg-elevated px-3 text-xs text-fg placeholder:text-subtle focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <select
            aria-label="Bookmark tag"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value as BookmarkTag | "")}
            className="h-9 rounded-lg border border-border bg-elevated px-2 text-xs text-fg sm:w-28 focus:outline-none focus:ring-1 focus:ring-accent"
          >
            <option value="">No tag</option>
            {BOOKMARK_TAGS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm" className="h-9 gap-1.5 text-xs shrink-0">
            <Plus className="size-3.5" />
            Add note
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {props.chapters && props.chapters.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={handleImportChapters}
            >
              <ListChecks className="size-3 text-accent" />
              Import {props.chapters.length} Chapters
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-[11px]"
            onClick={() => setShowImport((v) => !v)}
          >
            <Upload className="size-3" />
            Bulk Paste Timestamps
          </Button>
        </div>
      </form>

      {showImport ? (
        <div className="space-y-2 rounded-xl border border-border bg-elevated/40 p-3 text-xs">
          <p className="text-[11px] text-muted">
            Paste YouTube chapter lists or timestamped notes (one per line, e.g. <span className="font-mono">1:30 Key insight</span>):
          </p>
          <textarea
            rows={4}
            aria-label="Timestamps and notes" value={importDraft}
            onChange={(e) => setImportDraft(e.target.value)}
            placeholder={"0:00 Intro\n1:45 Important benchmark\n4:10 Final takeaway"}
            className="w-full rounded-lg border border-border bg-surface p-2 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="sm" className="h-7 text-[11px]" onClick={() => setShowImport(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" className="h-7 text-[11px]" onClick={handleBulkPasteImport}>
              Import Lines
            </Button>
          </div>
        </div>
      ) : null}

      {videoBookmarks.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              <button
                type="button"
                onClick={() => setFilterTag("all")}
                className={cn(
                  "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                  filterTag === "all"
                    ? "border-accent/50 bg-accent/15 text-accent"
                    : "border-border bg-elevated/50 text-muted hover:text-fg",
                )}
              >
                All ({videoBookmarks.length})
              </button>
              {BOOKMARK_TAGS.filter((t) => videoBookmarks.some((b) => b.tag === t.id)).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFilterTag(t.id)}
                  className={cn(
                    "rounded-full border px-2 py-0.5 font-mono cursor-pointer",
                    filterTag === t.id
                      ? "border-accent/50 bg-accent/15 text-accent"
                      : "border-border bg-elevated/50 text-muted hover:text-fg",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("markdown", true)}
              >
                <Copy className="size-3" />
                .md
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("chapters", true)}
              >
                <Copy className="size-3" />
                YT Chapters
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("srt")}
              >
                <Download className="size-3" />
                .srt
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("vtt")}
              >
                <Download className="size-3" />
                .vtt
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("csv")}
              >
                <Download className="size-3" />
                .csv
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-[10px]"
                onClick={() => handleExport("json")}
              >
                <Download className="size-3" />
                .json
              </Button>
              <ConfirmAction question="Delete all bookmarks for this video?" onConfirm={() => clearVideo(props.videoId)}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[10px] text-subtle hover:text-danger"
                >
                  Clear
                </Button>
              </ConfirmAction>
            </div>
          </div>

          <ul className="space-y-1.5">
            {visibleBookmarks.map((b) => {
              const isEditing = editingId === b.id;
              const range = clipRanges.find((r) => r.start === b.timestampSec);
              return (
                <li
                  key={b.id}
                  className="rounded-lg border border-border bg-elevated/40 px-2.5 py-2 text-xs"
                >
                  {isEditing ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={editTime}
                        onChange={(e) => setEditTime(e.target.value)}
                        aria-label="Edit bookmark timestamp"
                        className="h-7 w-20 rounded border border-border bg-surface px-2 font-mono text-[11px] text-fg"
                      />
                      <input
                        type="text"
                        value={editNote}
                        onChange={(e) => setEditNote(e.target.value)}
                        aria-label="Edit bookmark note"
                        className="h-7 flex-1 min-w-[140px] rounded border border-border bg-surface px-2 text-[11px] text-fg"
                      />
                      <select
                        value={editTag}
                        onChange={(e) => setEditTag(e.target.value as BookmarkTag | "")}
                        aria-label="Edit bookmark tag"
                        className="h-7 rounded border border-border bg-surface px-1.5 text-[11px] text-fg"
                      >
                        <option value="">No tag</option>
                        {BOOKMARK_TAGS.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(b.id)}
                        aria-label="Save bookmark edit"
                        className="rounded p-1 text-success hover:bg-success/10 cursor-pointer"
                      >
                        <Check className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        aria-label="Cancel bookmark edit"
                        className="rounded p-1 text-subtle hover:text-fg cursor-pointer"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] text-accent shrink-0">
                          {formatDuration(b.timestampSec)}
                        </span>
                        {b.tag ? (
                          <span className="rounded-full border border-border bg-surface px-1.5 py-0.5 font-mono text-[9px] uppercase text-muted shrink-0">
                            {b.tag}
                          </span>
                        ) : null}
                        <span className="truncate text-fg">{b.note}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {props.onClipAt ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-[11px] text-muted hover:text-accent"
                            onClick={() => props.onClipAt?.(b.timestampSec, range?.end)}
                            title={range ? `Clip ${formatDuration(range.start)}–${formatDuration(range.end)}` : "Start clip here"}
                          >
                            <Scissors className="size-3 mr-1" />
                            Clip
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-1.5 text-subtle hover:text-fg"
                          aria-label="Edit bookmark"
                          onClick={() => {
                            setEditingId(b.id);
                            setEditTime(formatDuration(b.timestampSec));
                            setEditNote(b.note);
                            setEditTag(b.tag ?? "");
                          }}
                        >
                          <Pencil className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-1.5 text-subtle hover:text-danger"
                          aria-label="Delete bookmark"
                          onClick={() => remove(b.id)}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-border p-3 text-xs text-muted">
          <Bookmark className="size-3.5 text-subtle shrink-0" />
          Save timestamped notes for quotes, research moments, or clip markers.
        </div>
      )}
    </div>
  );
}

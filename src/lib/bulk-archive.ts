import type { BulkItem } from "./bulk-download.ts";
import {
  hasDownloadArchiveEntry,
  type DownloadArchive,
  type DownloadArchiveEntry,
} from "./download-archive.ts";

export function archiveEntryForBulkItem(
  item: Pick<BulkItem, "id" | "preset">,
  title: string | null,
  filename: string | null,
  downloadedAt = Date.now(),
): DownloadArchiveEntry {
  return {
    videoId: item.id,
    presetId: item.preset,
    title,
    filename,
    downloadedAt,
  };
}

/** Mark queue entries already present in this owner's local archive. Explicit
 * redownloads are the one deliberate override; finished/active rows are left alone. */
export function applyDownloadArchiveSkips(
  items: BulkItem[],
  archive: DownloadArchive,
): { items: BulkItem[]; newlySkipped: number } {
  let newlySkipped = 0;
  const next = items.map((item) => {
    const eligible = item.status === "pending" || item.status === "ready" || item.status === "failed" || item.status === "resolving";
    if (!eligible || item.forceRedownload || !hasDownloadArchiveEntry(archive, item.id, item.preset)) return item;
    if (item.status !== "skipped") newlySkipped += 1;
    return {
      ...item,
      status: "skipped" as const,
      progress: 0,
      error: null,
      skipReason: "archive" as const,
    };
  });
  return { items: next, newlySkipped };
}

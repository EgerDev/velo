import { toast } from "./lazy-toast.ts";
import {
  createBulkItems,
  importBatchJson,
  type BulkItem,
  type BulkQualityPreset,
} from "./bulk-download.ts";
import { resolveBulkVideos, resolveChannel, resolvePlaylist } from "./resolve-video.ts";
import { pickBestPreset } from "./youtube.ts";
import { withMetadataCookies } from "./metadata-payload.ts";
import { applyDownloadArchiveSkips } from "./bulk-archive.ts";
import { readDownloadArchive } from "./download-archive.ts";
import { mediaCacheOwner } from "./media-cache-owner.ts";

export async function resolveBulkMetadata(
  itemsToResolve: BulkItem[],
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void,
  signedIn?: boolean,
  resolveVideos: typeof resolveBulkVideos = resolveBulkVideos,
) {
  const ids = itemsToResolve.map((i) => i.id);
  if (!ids.length) return;
  mutate((prev) => prev.map((item) =>
    ids.includes(item.id) && (item.status === "pending" || item.status === "ready" || item.status === "failed")
      ? { ...item, status: "resolving" }
      : item,
  ));
  try {
    const results: Awaited<ReturnType<typeof resolveBulkVideos>> = [];
    // The server function caps one request at 50 ids; collections can now add
    // hundreds, so chunk instead of failing the whole metadata refresh.
    for (let offset = 0; offset < ids.length; offset += 50) {
      const chunk = ids.slice(offset, offset + 50);
      try {
        results.push(...await resolveVideos({ data: withMetadataCookies(signedIn, { ids: chunk }) }));
      } catch (error) {
        results.push(...chunk.map((id) => ({
          id,
          ok: false,
          error: error instanceof Error ? error.message : "Could not resolve metadata.",
        })));
      }
    }
    mutate((prev) =>
      prev.map((item) => {
        const match = results.find((r) => r.id === item.id);
        if (!match) return item;
        const nextStatus = item.status === "resolving" || item.status === "pending" ? "ready" : item.status;
        if (match.ok && match.video) {
          const v = match.video;
          const targetPreset =
            v.presets.find(
              (p) =>
                p.id === item.preset ||
                (item.preset === "4k" && (p.id === "2160p" || (p.height != null && p.height >= 2160))) ||
                (item.preset === "audio" && p.kind === "audio"),
            ) ?? pickBestPreset(v.presets);
          return {
            ...item,
            title: v.title,
            author: v.author,
            duration: v.duration,
            durationFormatted: v.duration
              ? `${Math.floor(v.duration / 60)}:${String(v.duration % 60).padStart(2, "0")}`
              : null,
            thumbnail: v.thumbnail,
            status: nextStatus,
            selectedItag: targetPreset?.itag ?? 137,
            selectedAudioItag: targetPreset?.audioItag ?? null,
            sizeFormatted: targetPreset?.size ? `${(targetPreset.size / (1024 * 1024)).toFixed(1)} MB` : null,
            filename: `${v.title}.${targetPreset?.ext || "mp4"}`,
          };
        }
        return { ...item, status: nextStatus, error: match.error ?? null };
      }),
    );
  } catch {
    mutate((prev) => prev.map((item) =>
      ids.includes(item.id) && item.status !== "skipped" && item.status !== "completed" && item.status !== "downloading"
        ? { ...item, status: "ready" }
        : item,
    ));
  }
}

export async function loadBulkLinks(opts: {
  inputText: string;
  items: BulkItem[];
  globalPreset: BulkQualityPreset;
  expandPlaylists: boolean;
  signedIn?: boolean;
  playlistLimit: number;
  extracted: { totalUnique: number; playlistIds: string[]; videoIds: string[]; channelInputs: string[] };
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  setInputText: (v: string) => void;
}) {
  if (/^\s*[[{]/.test(opts.inputText)) {
    const { items: imported, error } = importBatchJson(opts.inputText, opts.globalPreset);
    if (error) {
      toast.error(error);
      return;
    }
    const existing = new Set(opts.items.map((i) => i.id));
    const fresh = imported.filter((item) => !existing.has(item.id));
    if (!fresh.length) {
      toast.info("Every video in that manifest is already queued.");
      return;
    }
    const archived = applyDownloadArchiveSkips(fresh, readDownloadArchive(mediaCacheOwner()));
    const newItems = archived.items;
    opts.mutate((prev) => [...prev, ...newItems]);
    opts.setInputText("");
    toast.success(`Imported ${newItems.length} video(s) from the manifest.`);
    if (archived.newlySkipped) {
      toast.info(`${archived.newlySkipped} imported item(s) were already downloaded in this browser and are marked skipped.`);
    }
    void resolveBulkMetadata(newItems, opts.mutate, opts.signedIn);
    return;
  }
  if (!opts.extracted.totalUnique && !opts.extracted.playlistIds.length && !opts.extracted.channelInputs.length) {
    toast.error("No valid YouTube video, playlist, or channel links found in the text.");
    return;
  }
  const newVideoIds = [...opts.extracted.videoIds];
  const newVideoIdSet = new Set(newVideoIds);
  const collectionMetadata = new Map<string, { collectionTitle: string; collectionIndex: number }>();
  const collectionCount = opts.extracted.playlistIds.length + opts.extracted.channelInputs.length;
  if (collectionCount > 0 && opts.expandPlaylists) {
    const noun = collectionCount === 1 ? "collection" : "collections";
    toast.info(`Expanding ${collectionCount} ${noun}, up to ${opts.playlistLimit} items each...`);
    const requests: Array<{ label: string; run: () => Promise<Awaited<ReturnType<typeof resolvePlaylist>>> }> = [
      ...opts.extracted.playlistIds.map((plId) => ({
        label: plId,
        run: () =>
          resolvePlaylist({
            data: withMetadataCookies(opts.signedIn, {
              url: `https://www.youtube.com/playlist?list=${plId}`,
              limit: opts.playlistLimit,
            }),
          }),
      })),
      ...opts.extracted.channelInputs.map((input) => ({
        label: input,
        run: () =>
          resolveChannel({
            data: withMetadataCookies(opts.signedIn, { url: input, limit: opts.playlistLimit }),
          }),
      })),
    ];
    const settled = await Promise.allSettled(requests.map((request) => request.run()));
    settled.forEach((res, i) => {
      if (res.status === "fulfilled") {
        if (res.value.truncated) {
          const total = res.value.totalItems != null ? ` of ${res.value.totalItems}` : "";
          toast.info(
            `Queued the first ${res.value.items.length}${total} from "${res.value.title}" (limit ${opts.playlistLimit}).`,
          );
        }
        res.value.items.forEach((item, index) => {
          if (!collectionMetadata.has(item.id)) {
            collectionMetadata.set(item.id, {
              collectionTitle: res.value.title,
              collectionIndex: index + 1,
            });
          }
          if (!newVideoIdSet.has(item.id)) {
            newVideoIdSet.add(item.id);
            newVideoIds.push(item.id);
          }
        });
      } else {
        toast.warning(`Could not expand collection: ${requests[i]?.label ?? "unknown"}`);
      }
    });
  }
  if (!newVideoIds.length) {
    toast.error(collectionCount > 0 && !opts.expandPlaylists
      ? "Enable collection expansion to queue playlist or channel items."
      : "No video items could be extracted.");
    return;
  }
  const existingIds = new Set(opts.items.map((i) => i.id));
  const uniqueNewIds = newVideoIds.filter((id) => !existingIds.has(id));
  if (!uniqueNewIds.length) {
    toast.info("All entered links are already in the queue.");
    return;
  }
  const createdItems = createBulkItems(uniqueNewIds, opts.globalPreset).map((item) => ({
    ...item,
    ...collectionMetadata.get(item.id),
  }));
  const archived = applyDownloadArchiveSkips(createdItems, readDownloadArchive(mediaCacheOwner()));
  const newItems = archived.items;
  opts.mutate((prev) => [...prev, ...newItems]);
  opts.setInputText("");
  toast.success(`Added ${newItems.length} video(s) to the download queue.`);
  if (archived.newlySkipped) {
    toast.info(`${archived.newlySkipped} item(s) were already downloaded in this browser and are marked skipped.`);
  }
  void resolveBulkMetadata(newItems, opts.mutate, opts.signedIn);
}

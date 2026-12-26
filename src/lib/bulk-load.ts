import { channelIdFromAuthor } from "./bulk-output.ts";
import { toast } from "./lazy-toast.ts";
import {
  createBulkItems,
  resolveBulkPreset,
  importBatchJson,
  type BulkItem,
  type BulkQualityPreset,
} from "./bulk-download.ts";
import { resolveBulkVideos, resolveChannel, resolvePlaylist } from "./resolve-video.ts";
import { withMetadataCookies } from "./metadata-payload.ts";
import { applyDownloadArchiveSkips } from "./bulk-archive.ts";
import { readDownloadArchive } from "./download-archive.ts";
import { mediaCacheScope } from "./media-cache-owner.ts";

export async function resolveBulkMetadata(
  itemsToResolve: BulkItem[],
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void,
  signedIn?: boolean,
  resolveVideos: typeof resolveBulkVideos = resolveBulkVideos,
  signal?: AbortSignal,
) {
  const scope = mediaCacheScope();
  const stale = () => signal?.aborted || scope !== mediaCacheScope();
  const ids = itemsToResolve.map((i) => i.id);
  if (!ids.length || stale()) return;
  // Scope alone cannot distinguish remove + re-add of the same video within
  // one account. A new request supersedes earlier writes to that row.
  const requested = new Set(ids);
  const request = Symbol("metadata");
  mutate((prev) => prev.map((item) => {
    if (!requested.has(item.id) || item.status === "downloading" || item.status === "completed") return item;
    return { ...item, metadataRequest: request, status: item.status === "skipped" ? "skipped" : "resolving" };
  }));
  // Publish each chunk as soon as it becomes available. Missing rows must
  // also leave "resolving" so a queue run can retry them individually.
  for (let offset = 0; offset < ids.length; offset += 50) {
    if (stale()) return;
    const chunk = ids.slice(offset, offset + 50);
    let results: Awaited<ReturnType<typeof resolveBulkVideos>>;
    try {
      results = await resolveVideos({ data: withMetadataCookies(signedIn, { ids: chunk }) });
    } catch (error) {
      results = chunk.map((id) => ({
        id,
        ok: false,
        error: error instanceof Error ? error.message : "Could not resolve metadata.",
      }));
    }
    if (stale()) return;
    const byId = new Map(results.map((result) => [result.id, result]));
    const chunkIds = new Set(chunk);
    mutate((prev) => prev.map((item): BulkItem => {
      if (item.metadataRequest !== request || !chunkIds.has(item.id) ||
          item.status === "downloading" || item.status === "completed") return item;
      const match = byId.get(item.id);
      const next: BulkItem = {
        ...item,
        metadataRequest: undefined,
        status: item.status === "resolving" ? "ready" : item.status,
      };
      if (!match?.ok || !match.video) {
        return { ...next, error: match?.error ?? "Could not resolve metadata." };
      }
      const v = match.video;
      const target = resolveBulkPreset(item.preset, v.presets, v.formats);
      return {
        ...next,
        title: v.title,
        author: v.author,
        channelId: channelIdFromAuthor(v.authorUrl),
        duration: v.duration,
        durationFormatted: v.duration
          ? `${Math.floor(v.duration / 60)}:${String(v.duration % 60).padStart(2, "0")}`
          : null,
        thumbnail: v.thumbnail,
        error: null,
        resolvedPreset: target,
        selectedItag: target?.itag ?? null,
        selectedAudioItag: target?.audioItag ?? null,
        sizeFormatted: target?.size ? `${(target.size / (1024 * 1024)).toFixed(1)} MB` : null,
        filename: target ? `${v.title}.${target.ext}` : null,
      };
    }));
  }
}

/** Limit outstanding requests and publish in input order so the first playlist
 * still owns the index of an overlapping video. */
export async function expandCollections<T>(
  requests: Array<{ run: () => Promise<T> }>,
  stale: () => boolean,
  consume: (result: PromiseSettledResult<T>, index: number) => void,
) {
  const width = 3;
  for (let i = 0; i < requests.length && !stale(); i += width) {
    const group = requests.slice(i, i + width);
    const settled = await Promise.allSettled(group.map(async ({ run }) => run()));
    if (stale()) return;
    settled.forEach((result, offset) => consume(result, i + offset));
  }
}

/** One expansion per mounted queue. Claim synchronously, before a second
 * click can observe the rendered disabled state. Keep edits made in flight. */
export async function submitBulkLinks(
  pending: { current: boolean },
  submitted: string,
  setInput: (update: (current: string) => string) => void,
  setLoading: (loading: boolean) => void,
  load: (clearSubmitted: () => void) => Promise<void>,
) {
  if (pending.current) return;
  pending.current = true;
  setLoading(true);
  try {
    await load(() => setInput((current) => current === submitted ? "" : current));
  } finally {
    pending.current = false;
    setLoading(false);
  }
}

export async function loadBulkLinks(opts: {
  inputText: string;
  signal?: AbortSignal;
  currentItems?: () => BulkItem[];
  items: BulkItem[];
  globalPreset: BulkQualityPreset;
  expandPlaylists: boolean;
  signedIn?: boolean;
  playlistLimit: number;
  extracted: { totalUnique: number; playlistIds: string[]; videoIds: string[]; channelInputs: string[] };
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  clearSubmitted: () => void;
}) {
  const scope = mediaCacheScope();
  if (opts.signal?.aborted) return;
  if (/^\s*[[{]/.test(opts.inputText)) {
    const { items: imported, error } = importBatchJson(opts.inputText, opts.globalPreset);
    if (error) {
      toast.error(error);
      return;
    }
    const existing = new Set((opts.currentItems?.() ?? opts.items).map((i) => i.id));
    const fresh = imported.filter((item) => !existing.has(item.id));
    if (!fresh.length) {
      toast.info("Every video in that manifest is already queued.");
      return;
    }
    const archived = applyDownloadArchiveSkips(fresh, readDownloadArchive(scope.owner));
    const newItems = archived.items;
    opts.mutate((prev) => [...prev, ...newItems]);
    opts.clearSubmitted();
    toast.success(`Imported ${newItems.length} video(s) from the manifest.`);
    if (archived.newlySkipped) {
      toast.info(`${archived.newlySkipped} imported item(s) were already downloaded in this browser and are marked skipped.`);
    }
    void resolveBulkMetadata(newItems, opts.mutate, opts.signedIn, resolveBulkVideos, opts.signal);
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
            signal: opts.signal,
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
            signal: opts.signal,
            data: withMetadataCookies(opts.signedIn, { url: input, limit: opts.playlistLimit }),
          }),
      })),
    ];
    const stale = () => !!opts.signal?.aborted || scope !== mediaCacheScope();
    await expandCollections(requests, stale, (res, i) => {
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
    if (stale()) return;
  }
  if (!newVideoIds.length) {
    toast.error(collectionCount > 0 && !opts.expandPlaylists
      ? "Enable collection expansion to queue playlist or channel items."
      : "No video items could be extracted.");
    return;
  }
  const existingIds = new Set((opts.currentItems?.() ?? opts.items).map((i) => i.id));
  const uniqueNewIds = newVideoIds.filter((id) => !existingIds.has(id));
  if (!uniqueNewIds.length) {
    toast.info("All entered links are already in the queue.");
    return;
  }
  const createdItems = createBulkItems(uniqueNewIds, opts.globalPreset).map((item) => ({
    ...item,
    ...collectionMetadata.get(item.id),
  }));
  const archived = applyDownloadArchiveSkips(createdItems, readDownloadArchive(scope.owner));
  const newItems = archived.items;
  opts.mutate((prev) => [...prev, ...newItems]);
  opts.clearSubmitted();
  toast.success(`Added ${newItems.length} video(s) to the download queue.`);
  if (archived.newlySkipped) {
    toast.info(`${archived.newlySkipped} item(s) were already downloaded in this browser and are marked skipped.`);
  }
  void resolveBulkMetadata(newItems, opts.mutate, opts.signedIn, resolveBulkVideos, opts.signal);
}

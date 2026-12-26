import { savedExt } from "./youtube-format.ts";
import { resolveVideo } from "./resolve-video.ts";
import { downloadPresetFile, type DownloadPresetDeps, type DownloadProgress } from "./download-client.ts";
import { DownloadError, isUserAbort } from "./download-error.ts";
import { beginBuilderSave, discardPendingSave, watchPicker, type PendingSave } from "./builder-save.ts";
import { bulkAbortStatus, bulkMediaChoice, resolveBulkPreset, type BulkItem } from "./bulk-download.ts";
import { mediaCacheScope, type MediaCacheScope } from "./media-cache-owner.ts";
import { useHistoryStore } from "./history-store.ts";
import { withMetadataCookies } from "./metadata-payload.ts";
import { cookiesForDownload } from "./cookie-store.ts";
import { archiveEntryForBulkItem } from "./bulk-archive.ts";
import { toast } from "./lazy-toast.ts";
import { recordDownloadArchiveEntry } from "./download-archive.ts";
import { bulkOutputName, channelIdFromAuthor } from "./bulk-output.ts";
import type { FilenameSanitizationMode } from "./output-template.ts";

export async function processBulkItem(opts: {
  item: BulkItem;
  signedIn?: boolean;
  signal?: AbortSignal;
  scope?: MediaCacheScope;
  outputTemplate?: string;
  sanitizationMode?: FilenameSanitizationMode;
  pending?: PendingSave;
  downloadDeps?: DownloadPresetDeps;
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
}) {
  const { item, mutate, scope = mediaCacheScope() } = opts;
  if (item.preset === "transcript") {
    const { processBulkTranscriptItems } = await import("./transcript-batch.ts");
    await processBulkTranscriptItems({
      items: [item],
      signal: opts.signal,
      scope,
      mutate,
      cookies: cookiesForDownload(opts.signedIn),
      outputTemplate: opts.outputTemplate,
      sanitizationMode: opts.sanitizationMode,
    });
    return;
  }
  let pendingSave: ReturnType<typeof beginBuilderSave> | undefined;
  let wrote = false;
  let lastPct = -1;
  try {
    let title = item.title;
    let author = item.author;
    let channelId = item.channelId;
    let target = item.resolvedPreset;
    if (!title || !target) {
      const v = await resolveVideo({ signal: opts.signal, data: withMetadataCookies(opts.signedIn, { url: item.url }) });
      title = v.title;
      author = v.author ?? author;
      channelId = channelIdFromAuthor(v.authorUrl) ?? channelId;
      target = resolveBulkPreset(item.preset, v.presets, v.formats);
    }
    if (!target) {
      throw new Error(`No compatible format for ${item.preset}. Select a different preset and retry.`);
    }
    const filename = bulkOutputName({
      ...item, title, author, channelId, sanitizationMode: opts.sanitizationMode,
    }, opts.outputTemplate, savedExt(target, target.formatTrack));
    opts.signal?.throwIfAborted();
    if (scope !== mediaCacheScope()) throw new Error("aborted");
    pendingSave = opts.pending ?? beginBuilderSave(filename, scope);
    const picker = new AbortController();
    watchPicker(pendingSave, picker);
    const signal = AbortSignal.any([picker.signal, scope.signal, ...(opts.signal ? [opts.signal] : [])]);
    const choice = bulkMediaChoice(target);
    const saved = await downloadPresetFile({
      videoId: item.id,
      title: title || item.id,
      ...choice.request,
      signedIn: opts.signedIn,
      filename,
      pendingSave,
      signal,
      onProgress: (prog: DownloadProgress) => {
        // Progress events fire per network chunk; cloning the item array per
        // tick is O(queue) × O(chunks). Whole percents are all the bar shows.
        if (signal.aborted || wrote) return;
        const pct = Math.max(10, Math.min(95, Math.round(prog.percent)));
        if (pct === lastPct) return;
        lastPct = pct;
        mutate((prev) =>
          prev.map((i) => (i.id === item.id ? { ...i, progress: pct } : i)),
        );
      },
    }, opts.downloadDeps);
    wrote = true;
    // A pause can abort network work, but it cannot undo a successful
    // native close or a handoff that the browser already accepted.
    if (signal.aborted && !pendingSave.outcome) return;
    const deliveredFilename = filename.replace(/\.[^./]+$/, `.${saved.ext}`);
    mutate((prev) =>
      prev.map((i) => (i.id === item.id
        ? { ...i, status: "completed", progress: 100, filename: deliveredFilename, error: null }
        : i)),
    );
    // Bulk saves belong in History too: the panel promises "saved files land
    // here", and a 20-video batch used to leave it empty. Same shape as a
    // single save (home-actions).
    if (scope === mediaCacheScope()) {
      const inHistory = await useHistoryStore.getState().record({
        id: item.id,
        title: title || item.id,
        author: author ?? "",
        thumbnail: item.thumbnail ?? `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`,
        duration: item.duration,
        url: item.url,
        lastItag: saved.itag,
        lastPreset: saved.title,
        lastExt: saved.ext,
        ...choice.history,
        audioItag: saved.audioItag ?? target.audioItag,
      });
      if (scope !== mediaCacheScope()) return;
      if (!inHistory) toast.warning("Download finished, but History could not be updated.");
      const recorded = await recordDownloadArchiveEntry(
        scope.owner,
        archiveEntryForBulkItem(item, title || item.id, deliveredFilename),
      );
      if (!recorded) toast.warning("Download finished, but the duplicate archive could not be updated.");
    }
  } catch (cause) {
    if (wrote) {
      toast.warning("Download finished, but the browser could not update your records.");
      return;
    }
    // A source can fail before the picker settles. Wait for its decision
    // before retrying so dismissal or a failed destination never opens another.
    if (pendingSave && !opts.signal?.aborted) await pendingSave.writable;
    void discardPendingSave(pendingSave);
    const err = pendingSave?.openFailed
      ? new DownloadError("Couldn’t open the chosen file. Choose a writable destination.", "destination")
      : cause;
    if (pendingSave?.pickerCancelled() || (!(err instanceof DownloadError && err.code === "destination") && isUserAbort(err, opts.signal))) {
      const status = bulkAbortStatus({
        pickerCancelled: pendingSave?.pickerCancelled() === true,
        signal: opts.signal,
      });
      mutate((prev) => prev.map((i) => (i.id === item.id ? { ...i, status, progress: 0 } : i)));
      return;
    }
    const errMsg = err instanceof Error ? err.message : "Download failed.";
    mutate((prev) =>
      prev.map((i) =>
        i.id === item.id ? { ...i, status: "failed", error: errMsg, retryCount: i.retryCount + 1 } : i,
      ),
    );
    if (err instanceof DownloadError && (err.code === "destination" || err.code === "archive")) return "stop-retry" as const;
  }
}

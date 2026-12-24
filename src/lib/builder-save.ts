import { isBuilderPreview, safeDownloadName } from "./builder-env.ts";
import { mediaCacheScope, type MediaCacheScope } from "./media-cache-owner.ts";

type WritableSink = {
  write: (data: Blob) => Promise<void> | void;
  close: () => Promise<void> | void;
  abort?: () => Promise<void> | void;
};

type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ createWritable: () => Promise<WritableSink> }>;
};

export type PendingSave = {
  writable: Promise<WritableSink | null>;
  scope: MediaCacheScope;
  /** True after the user dismisses the picker. Distinct from "no picker". */
  pickerCancelled: () => boolean;
};

/**
 * Must run in the same tick as the click. Grok’s preview iframe drops the
 * user-gesture if we `await` a download first, then the Save picker is blocked
 * and `<a download>` may navigate the iframe instead of saving.
 */
export function beginBuilderSave(filename: string, scope = mediaCacheScope()): PendingSave {
  const picker = typeof window === "undefined" ? undefined : (window as PickerWindow).showSaveFilePicker;
  if (typeof picker !== "function" || scope !== mediaCacheScope()) {
    return { writable: Promise.resolve(null), scope, pickerCancelled: () => false };
  }
  const name = safeDownloadName(filename);
  const ext = name.includes(".") ? `.${name.split(".").pop()}` : ".mp4";
  let cancelled = false;
  const writable = picker
    .call(window, {
      suggestedName: name,
      types: [{ description: "Media", accept: { "application/octet-stream": [ext] } }],
    })
    .then((handle) => handle.createWritable())
    .catch((error: unknown) => {
      // The user dismissed the picker. That is a cancel, not "no picker",
      // so the caller must not fall through to an `<a download>` click.
      // Resolve instead of rejecting: the download is still in flight and
      // nothing is awaiting this promise yet.
      if (error instanceof Error && error.name === "AbortError") cancelled = true;
      return null;
    });
  return { writable, scope, pickerCancelled: () => cancelled };
}

/**
 * "saved" — written to the user's chosen file. "unavailable" — no picker (fall
 * back to a download). "failed" — the user picked a destination but the write to
 * it failed (disk full, file locked, cloud-sync reject); the caller must NOT
 * report success, because the chosen file was left empty/unmodified.
 */
export type WriteResult = "saved" | "unavailable" | "failed";

/**
 * Release a picker writable that will never be written — the download failed or
 * was cancelled after the user already chose a destination. The browser creates
 * the chosen file the moment the dialog is confirmed, so simply dropping the
 * promise leaves an open writable and a 0-byte file sitting at that location.
 *
 * Only `abort()`: `close()` would COMMIT the empty swap file, truncating a file
 * the user picked that already had content.
 */
export async function discardPendingSave(pending: PendingSave | undefined): Promise<void> {
  if (!pending) return;
  try {
    const writable = await pending.writable;
    await writable?.abort?.();
  } catch {
    /* already closed, aborted, or never opened */
  }
}

export async function writePendingSave(
  pending: PendingSave | undefined,
  blob: Blob,
): Promise<WriteResult> {
  if (!pending) return "unavailable";
  const writable = await pending.writable;
  if (pending.pickerCancelled()) throw new DOMException("aborted", "AbortError");
  if (!writable) return "unavailable";
  if (pending.scope !== mediaCacheScope()) {
    await discardPendingSave(pending);
    throw new DOMException("aborted", "AbortError");
  }
  try {
    await writable.write(blob);
    await writable.close();
    return "saved";
  } catch {
    try {
      if (typeof writable.abort === "function") {
        await writable.abort();
      } else {
        await writable.close();
      }
    } catch {
      /* already closed or aborted */
    }
    return "failed";
  }
}

/**
 * Save without navigating the Grok preview. Prefer the picker opened at click;
 * otherwise blob + `<a download target="_blank">` so a blocked download attr
 * opens a tab instead of replacing the app.
 */
export async function saveMediaBlob(
  blob: Blob,
  filename: string,
  pending?: PendingSave,
  cache?: { videoId: string; itag: number; scope?: MediaCacheScope; cacheVariant?: string },
  signal?: AbortSignal,
): Promise<"picker" | "download" | "tab"> {
  const scope = pending?.scope ?? cache?.scope ?? mediaCacheScope();
  const { blobIsMedia, putCachedMedia } = await import("./media-cache.ts");
  if (signal?.aborted || scope !== mediaCacheScope()) throw new DOMException("aborted", "AbortError");
  if (!(await blobIsMedia(blob))) {
    throw new Error("Got a block page instead of media.");
  }
  if (signal?.aborted || scope !== mediaCacheScope()) throw new DOMException("aborted", "AbortError");
  const name = safeDownloadName(filename);
  if (cache) {
    const { scope: _cacheScope, ...cacheRow } = cache;
    void putCachedMedia({ ...cacheRow, filename: name, blob }, scope).catch(() => undefined);
  }
  const written = await writePendingSave(pending, blob);
  if (written === "saved") return "picker";
  if (written === "failed") {
    // The user picked a destination and the write to it failed — never fall back
    // silently and report success, which would leave the chosen file empty while
    // the caller shows "Saved".
    throw new Error("Couldn’t write to the location you picked. Check free space and try again.");
  }
  if (signal?.aborted || scope !== mediaCacheScope()) throw new DOMException("aborted", "AbortError");

  const href = URL.createObjectURL(blob);
  const framed = window.parent !== window;
  const preview = framed || isBuilderPreview();
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    link.rel = "noopener";
    link.referrerPolicy = "no-referrer";
    if (!preview) link.target = "_blank";
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (preview) {
      try {
        window.open(href, "_blank", "noopener,noreferrer");
      } catch {
        /* popup blocked — download attr already ran */
      }
      return "tab";
    }
    return "download";
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }
}

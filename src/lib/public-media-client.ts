import { beginBuilderSave, discardPendingSave, saveMediaBlob, watchPicker } from "./builder-save";
import { downloadBlobFile } from "./download-file";
import { downloadHeaders } from "./guest-id";
import { mediaCacheScope } from "./media-cache-owner";
import { publicPage, type MediaChoice, type MediaClip, type PublicMedia } from "./public-media";

async function post(payload: object, signal: AbortSignal) {
  const response = await fetch("/api/media", {
    method: "POST",
    signal,
    headers: downloadHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || "Couldn’t reach the video. Try again shortly.");
  }
  return response;
}

export async function resolvePublic(url: string, signal: AbortSignal): Promise<PublicMedia> {
  const response = await post({ op: "resolve", url }, signal);
  return response.json();
}

interface SavedPage {
  url: string;
  key: string;
  title: string;
  quality: string;
  clip?: MediaClip;
}
const historyKey = (owner: string) => "velo-public-pages:" + owner;
export function savedPages(owner: string): SavedPage[] {
  try {
    const entries: SavedPage[] = JSON.parse(localStorage.getItem(historyKey(owner)) || "[]");
    return entries.filter((row) => publicPage(row.url)?.key === row.key);
  } catch {
    return [];
  }
}

export function writePages(owner: string, pages: SavedPage[]) {
  try {
    localStorage.setItem(historyKey(owner), JSON.stringify(pages.slice(0, 30)));
  } catch {
    /* History is optional when storage is unavailable. */
  }
}

export async function savePublic(
  url: string,
  media: PublicMedia,
  choice: MediaChoice,
  controller: AbortController,
  clip?: MediaClip,
  bulk = false,
) {
  const scope = mediaCacheScope();
  const { signal } = controller;
  const filename = media.title + (clip ? " clip" : "") + "." + (clip ? "mp4" : choice.ext);
  const pending = bulk || choice.caption ? undefined : beginBuilderSave(filename);
  if (pending) watchPicker(pending, controller);
  try {
    const response = await post(
      { op: "save", lookupId: media.lookupId, choiceId: choice.id, clip },
      signal,
    );
    const blob = await response.blob();
    if (scope !== mediaCacheScope() || signal.aborted)
      throw new DOMException("Cancelled", "AbortError");
    if (choice.caption) {
      downloadBlobFile(blob, "captions." + choice.caption + "." + choice.ext);
      return "download";
    }
    const result = await saveMediaBlob(blob, filename, pending, undefined, signal);
    const page = publicPage(url);
    if (page && scope === mediaCacheScope() && !signal.aborted) {
      writePages(scope.owner, [
        { ...page, title: media.title, quality: choice.label + choice.ext, clip },
        ...savedPages(scope.owner).filter((p) => p.key !== page.key),
      ]);
    }
    return result;
  } finally {
    await discardPendingSave(pending);
  }
}

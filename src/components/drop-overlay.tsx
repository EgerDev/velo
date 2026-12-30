import { splitMediaLinks } from "@/lib/public-media";
import { useEffect, useRef, useState } from "react";
import { UploadCloud } from "lucide-react";
import { extractYoutubeLinks } from "@/lib/bulk-download";
import { parseVideoId } from "@/lib/youtube";
import { toast } from "@/lib/lazy-toast";

export function DropOverlay(props: {
  onDropSingleUrl: (url: string) => void;
  onDropBulkIds: (ids: string[]) => void;
}) {
  const [active, setActive] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    function hasDroppablePayload(dt: DataTransfer | null): boolean {
      if (!dt) return false;
      return dt.types.includes("Files") || dt.types.includes("text/uri-list") || dt.types.includes("text/plain");
    }

    function onDragEnter(e: DragEvent) {
      if (!hasDroppablePayload(e.dataTransfer)) return;
      depthRef.current += 1;
      setActive(true);
    }

    function onDragOver(e: DragEvent) {
      if (!hasDroppablePayload(e.dataTransfer)) return;
      e.preventDefault();
    }

    function onDragLeave() {
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setActive(false);
    }

    async function handleTextPayload(raw: string) {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const { youtube, links } = splitMediaLinks(trimmed);
      const extracted = extractYoutubeLinks(youtube);
      if (links.length) {
        const all = [...extracted.videoIds, ...links];
        if (all.length === 1) props.onDropSingleUrl(all[0]);
        else props.onDropBulkIds(all);
        return;
      }
      if (extracted.videoIds.length > 1) {
        props.onDropBulkIds(extracted.videoIds);
        return;
      }
      if (extracted.videoIds.length === 1) {
        const single = parseVideoId(trimmed) ? trimmed : `https://www.youtube.com/watch?v=${extracted.videoIds[0]}`;
        props.onDropSingleUrl(single);
        return;
      }
      if (extracted.playlistIds.length > 0) {
        props.onDropSingleUrl(`https://www.youtube.com/playlist?list=${extracted.playlistIds[0]}`);
        return;
      }
      toast.info("No video URLs found in the dropped content.");
    }

    function onDrop(e: DragEvent) {
      depthRef.current = 0;
      setActive(false);
      // Let dedicated drop targets (like the Bulk textarea) handle their own drop.
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;
      if (!hasDroppablePayload(e.dataTransfer)) return;
      e.preventDefault();

      const file = e.dataTransfer?.files?.[0];
      if (file && /\.(txt|csv|json|m3u|m3u8)$/i.test(file.name)) {
        void file.text().then(handleTextPayload);
        return;
      }
      const uri = e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain") || "";
      if (uri) void handleTextPayload(uri);
    }

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [props]);

  if (!active) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-bg/80 backdrop-blur-md p-6"
    >
      <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-accent bg-surface/95 px-8 py-10 text-center shadow-2xl">
        <span className="flex size-12 items-center justify-center rounded-xl bg-accent/15 text-accent">
          <UploadCloud className="size-6" />
        </span>
        <p className="font-display text-2xl tracking-[var(--tracking-tight)] text-fg">
          Drop video link or batch file
        </p>
        <p className="text-xs text-muted">
          Drop a single video or playlist URL to open it immediately, or drop multiple links / a .txt, .csv, or .json file to queue them in Bulk.
        </p>
      </div>
    </div>
  );
}

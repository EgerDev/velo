import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { resolvePublic, savePublic } from "@/lib/public-media-client";

function hostname(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "Invalid link";
  }
}

export type QueueState = [string[], React.Dispatch<React.SetStateAction<string[]>>];

export function PublicQueue({
  queue: [links, setLinks],
  open,
}: {
  queue: QueueState;
  open?: (url: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(new Map<string, string>());
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  function mark(url: string, message: string) {
    setStatus((prev) => new Map(prev).set(url, message));
  }
  async function download() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    for (const url of links) {
      if (controller.signal.aborted) break;
      mark(url, "Preparing…");
      try {
        const media = await resolvePublic(url, controller.signal);
        controller.signal.throwIfAborted();
        await savePublic(url, media, media.choices[0], controller, undefined, true);
        setLinks((rows) => rows.filter((row) => row !== url));
        mark(url, "");
      } catch (e) {
        mark(
          url,
          controller.signal.aborted ? "Cancelled" : e instanceof Error ? e.message : "Unavailable",
        );
      }
    }
    current.current = null;
    setBusy(false);
  }
  if (!links.length) return null;
  return (
    <section className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3>Other sites ({links.length})</h3>
        <Button onClick={() => (busy ? current.current?.abort() : void download())}>
          {busy ? "Cancel" : "Download best available"}
        </Button>
      </div>
      <p className="text-xs text-muted">
        Saved separately, one at a time. These links clear on refresh.
      </p>
      {links.map((url, i) => (
        <div key={url} className="flex items-center gap-3">
          <button
            disabled={busy}
            className="min-w-0 flex-1 truncate py-2 text-left hover:text-accent"
            onClick={() => open?.(url)}
          >
            {i + 1}. {hostname(url)}
          </button>
          <span role="status" className="max-w-[55%] text-xs text-muted">
            {status.get(url)}
          </span>
          <button
            className="py-2 text-xs text-muted"
            disabled={busy}
            onClick={() => setLinks((rows) => rows.filter((x) => x !== url))}
          >
            Remove
          </button>
        </div>
      ))}
    </section>
  );
}

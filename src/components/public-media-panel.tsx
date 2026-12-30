import { useEffect, useRef, useState } from "react";
import { Download, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mediaCacheScope } from "@/lib/media-cache-owner";
import { savePublic, savedPages, writePages } from "@/lib/public-media-client";
import type { MediaChoice, PublicMedia } from "@/lib/public-media";
import { formatDuration } from "@/lib/youtube-parse";

const field =
  "min-h-11 max-w-full rounded-xl border border-border bg-surface px-3 text-sm text-fg focus-visible:outline-accent";
export function PublicMediaPanel({ url, media }: { url: string; media: PublicMedia }) {
  const videos = media.choices.filter((c) => !c.caption);
  const captions = media.choices.filter((c) => c.caption);
  const [previous] = useState(() => savedPages(mediaCacheScope().owner).find((p) => p.url === url));
  const [id, setId] = useState(
    () => (videos.find((c) => c.label + c.ext === previous?.quality) || videos[0]).id,
  );
  const choice = videos.find((c) => c.id === id)!;
  const [cut, setCut] = useState(Boolean(previous?.clip));
  const [start, setStart] = useState(String(previous?.clip?.start ?? 0));
  const [end, setEnd] = useState(String(previous?.clip?.end ?? Math.min(media.duration || 30, 30)));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  const invalid =
    cut &&
    (!start ||
      !end ||
      !(+start >= 0 && +end > +start && +end - +start <= 600 && +end <= (media.duration || 86400)));

  async function save(target: MediaChoice) {
    if (run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setNotice("Preparing your file…");
    try {
      const result = await savePublic(
        url,
        media,
        target,
        controller,
        cut && !target.caption ? { start: +start, end: +end } : undefined,
      );
      setNotice(
        result === "picker"
          ? "Saved."
          : result === "tab"
            ? "Opened in a new tab."
            : "Download started.",
      );
    } catch (e) {
      setNotice(
        controller.signal.aborted
          ? "Save cancelled."
          : e instanceof Error
            ? e.message
            : "Couldn’t save this file.",
      );
    } finally {
      run.current = null;
      setBusy(false);
    }
  }

  return (
    <section className="panel rise mt-5 space-y-4 p-5 sm:p-6" aria-label="Video options">
      <div>
        <p className="text-xs text-muted break-all">
          {media.source}
          {media.duration ? " · " + formatDuration(media.duration) : ""}
        </p>
        <h2 className="mt-1 break-words text-lg font-medium text-fg">{media.title}</h2>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          disabled={busy}
          className={field}
          aria-label="Video quality"
          value={id}
          onChange={(e) => setId(e.target.value)}
        >
          {videos.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label} · {c.ext.toUpperCase()}
            </option>
          ))}
        </select>
        <Button
          variant={cut ? "secondary" : "ghost"}
          disabled={busy}
          aria-expanded={cut}
          onClick={() => setCut(!cut)}
        >
          <Scissors className="size-4" />
          Clip &amp; Cut
        </Button>
        {captions.length > 0 && (
          <select
            disabled={busy}
            className={field}
            aria-label="Download captions"
            value=""
            onChange={(e) => {
              const c = captions.find((c) => c.id === e.target.value);
              if (c) void save(c);
            }}
          >
            <option value="" disabled>
              Captions
            </option>
            {captions.map((c) => (
              <option value={c.id} key={c.id}>
                {c.label} · {c.ext}
              </option>
            ))}
          </select>
        )}
        <Button
          className="ml-auto min-h-11"
          disabled={!busy && invalid}
          onClick={() => (busy ? run.current?.abort() : void save(choice))}
        >
          {!busy && <Download className="size-4" />}
          {busy ? "Cancel" : cut ? "Save clip" : "Download"}
        </Button>
      </div>
      {cut && (
        <fieldset disabled={busy} className="flex flex-wrap items-end gap-3 text-xs text-muted">
          <label>
            Start (s)
            <input
              className={field + " mt-1 block w-28"}
              type="number"
              min="0"
              step="0.1"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            End (s)
            <input
              className={field + " mt-1 block w-28"}
              type="number"
              min="0"
              step="0.1"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
          <span className="pb-3">
            {invalid
              ? "Choose up to 10 minutes within the video."
              : "MP4 · " + formatDuration(+end - +start)}
          </span>
        </fieldset>
      )}
      <p role="status" className="text-sm text-muted empty:hidden">
        {notice}
      </p>
    </section>
  );
}

export function PublicHistory({ open }: { open: (url: string) => void }) {
  const owner = mediaCacheScope().owner;
  const [pages, setPages] = useState(() => savedPages(owner));
  if (!pages.length) return null;
  return (
    <details className="mb-3 text-sm">
      <summary className="cursor-pointer py-2">Other sites ({pages.length})</summary>
      {pages.map((p) => (
        <button
          key={p.key}
          className="block w-full truncate py-2 text-left hover:text-accent"
          onClick={() => open(p.url)}
        >
          {p.title}
        </button>
      ))}
      <button
        className="py-2 text-muted"
        onClick={() => {
          writePages(owner, []);
          setPages([]);
        }}
      >
        Clear other sites
      </button>
    </details>
  );
}

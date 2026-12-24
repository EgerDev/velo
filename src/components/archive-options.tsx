import { Archive, ChevronDown } from "lucide-react";
import { useState } from "react";
import type { ArchivePostprocessOptions } from "@/lib/archive-postprocess";
import { archiveOptionAvailability } from "@/lib/archive-postprocess";
import type { CaptionTrack } from "@/lib/youtube";
import { cn } from "@/lib/utils";

type ArchiveOptionsProps = {
  options: ArchivePostprocessOptions;
  captions: CaptionTrack[];
  hasChapters: boolean;
  isAudio: boolean;
  disabled?: boolean;
  onChange: (next: ArchivePostprocessOptions) => void;
};

function countActive(options: ArchivePostprocessOptions): number {
  return [
    options.embedMetadata,
    options.embedChapters,
    options.embedThumbnail,
    options.embedSubtitles,
    options.removeSponsorblock,
    options.splitChapters,
  ].filter(Boolean).length;
}

function CheckRow(props: {
  name: string;
  label: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn("flex items-start gap-2.5 rounded-lg px-2 py-2 transition-colors", props.disabled ? "opacity-50" : "hover:bg-elevated/60 cursor-pointer")}>
      <input
        type="checkbox"
        name={props.name}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.checked)}
        className="mt-0.5 size-4 rounded border-border accent-[var(--accent)]"
      />
      <span className="min-w-0">
        <span className="block text-xs font-medium text-fg">{props.label}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-muted">{props.detail}</span>
      </span>
    </label>
  );
}

export function ArchiveOptions({
  options,
  captions,
  hasChapters,
  isAudio,
  disabled,
  onChange,
}: ArchiveOptionsProps) {
  const [open, setOpen] = useState(false);
  const active = countActive(options);
  const availability = archiveOptionAvailability({ captionCount: captions.length, hasChapters, isAudio });
  const set = <K extends keyof ArchivePostprocessOptions>(key: K, value: ArchivePostprocessOptions[K]) => {
    onChange({ ...options, [key]: value });
  };
  const subtitleValue = `${options.subtitleLang ?? ""}:${options.subtitleAuto ? "auto" : "manual"}`;

  return (
    <section className="mt-4 rounded-xl border border-border bg-surface/70" aria-label="Archival export options">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="rounded-lg bg-elevated p-1.5 text-muted">
            <Archive className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-fg">Archival export</span>
            <span className="block truncate text-[11px] text-muted">
              {active ? `${active} server-side option${active === 1 ? "" : "s"} enabled` : "Optional metadata, subtitles, and chapter packaging"}
            </span>
          </span>
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>

      {open ? (
        <div className="border-t border-border px-2 py-2">
          <p className="mx-2 mb-2 text-[11px] leading-relaxed text-muted">
            Applied by the server-side yt-dlp pipeline for full downloads. If processing fails, Velo reports the failure rather than silently saving an unprocessed copy.
          </p>
          {availability.message ? (
            <p className="mx-2 mb-2 rounded-md bg-elevated/70 px-2 py-1.5 text-[11px] text-muted">{availability.message}</p>
          ) : null}
          <div className="mx-2 mb-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">Quick presets:</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...options,
                  embedMetadata: true,
                  embedChapters: availability.embedChapters,
                  embedThumbnail: true,
                  embedSubtitles: false,
                  removeSponsorblock: false,
                  splitChapters: false,
                })
              }
              className="rounded-md border border-border bg-elevated/70 px-2 py-0.5 text-muted hover:border-accent/40 hover:text-fg disabled:opacity-40 cursor-pointer"
            >
              Plex / Jellyfin
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...options,
                  embedMetadata: true,
                  embedChapters: availability.embedChapters,
                  embedThumbnail: true,
                  embedSubtitles: false,
                  removeSponsorblock: true,
                  splitChapters: false,
                })
              }
              className="rounded-md border border-border bg-elevated/70 px-2 py-0.5 text-muted hover:border-accent/40 hover:text-fg disabled:opacity-40 cursor-pointer"
            >
              Ad-free Podcast
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...options,
                  embedMetadata: true,
                  embedChapters: availability.embedChapters,
                  embedThumbnail: true,
                  embedSubtitles: availability.embedSubtitles,
                  subtitleLang: options.subtitleLang ?? captions[0]?.languageCode ?? "en",
                  subtitleAuto: options.subtitleLang ? options.subtitleAuto : captions[0]?.kind === "asr",
                  removeSponsorblock: true,
                  splitChapters: false,
                })
              }
              className="rounded-md border border-border bg-elevated/70 px-2 py-0.5 text-muted hover:border-accent/40 hover:text-fg disabled:opacity-40 cursor-pointer"
            >
              Full Archive
            </button>
            {active > 0 ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...options,
                    embedMetadata: false,
                    embedChapters: false,
                    embedThumbnail: false,
                    embedSubtitles: false,
                    removeSponsorblock: false,
                    splitChapters: false,
                  })
                }
                className="rounded-md border border-border bg-surface px-2 py-0.5 text-subtle hover:text-danger disabled:opacity-40 cursor-pointer"
              >
                Reset
              </button>
            ) : null}
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            <CheckRow
              name="embed-metadata"
              label="Embed metadata"
              detail="Title, uploader, date, and description where the container supports them."
              checked={options.embedMetadata}
              disabled={disabled}
              onChange={(value) => set("embedMetadata", value)}
            />
            <CheckRow
              name="embed-chapters"
              label="Embed chapter markers"
              detail="Write YouTube chapter markers into the media file."
              checked={options.embedChapters}
              disabled={disabled || !availability.embedChapters}
              onChange={(value) => set("embedChapters", value)}
            />
            <CheckRow
              name="embed-thumbnail"
              label="Embed thumbnail"
              detail="Attach the best available cover image."
              checked={options.embedThumbnail}
              disabled={disabled}
              onChange={(value) => set("embedThumbnail", value)}
            />
            <CheckRow
              name="embed-subtitles"
              label="Embed subtitles"
              detail={isAudio ? "Not available for audio-only files." : "Embed one selected caption track when the container supports it."}
              checked={options.embedSubtitles}
              disabled={disabled || !availability.embedSubtitles}
              onChange={(value) => set("embedSubtitles", value)}
            />
            <CheckRow
              name="remove-sponsorblock"
              label="Remove SponsorBlock segments"
              detail="Cut SponsorBlock's default removal categories on the server."
              checked={options.removeSponsorblock}
              disabled={disabled}
              onChange={(value) => set("removeSponsorblock", value)}
            />
            <CheckRow
              name="split-chapters"
              label="Split chapters into a ZIP"
              detail="Save each chapter as its own file inside one zip archive."
              checked={options.splitChapters}
              disabled={disabled || !availability.splitChapters}
              onChange={(value) => set("splitChapters", value)}
            />
          </div>
          {options.embedSubtitles && availability.embedSubtitles ? (
            <label className="mx-2 mt-2 flex flex-col gap-1.5 text-xs font-medium text-fg sm:flex-row sm:items-center sm:justify-between">
              <span>Subtitle track</span>
              <select
                value={subtitleValue}
                onChange={(event) => {
                  const [lang, kind] = event.target.value.split(":");
                  onChange({
                    ...options,
                    subtitleLang: lang || "en",
                    subtitleAuto: kind === "auto",
                  });
                }}
                className="h-8 rounded-md border border-border bg-surface px-2 text-xs text-fg"
              >
                {captions.map((caption) => {
                  const value = `${caption.languageCode}:${caption.kind === "asr" ? "auto" : "manual"}`;
                  return (
                    <option key={`${caption.vssId}-${caption.kind}`} value={value}>
                      {caption.languageName}{caption.kind === "asr" ? " (auto)" : ""}
                    </option>
                  );
                })}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

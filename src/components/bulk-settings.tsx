import { useState } from "react";
import type { BulkItem, BulkQualityPreset, BulkQueueOptions } from "@/lib/bulk-download";
import {
  OUTPUT_TEMPLATE_PRESETS,
  renderOutputTemplate,
  validateOutputTemplate,
  type FilenameSanitizationMode,
} from "@/lib/output-template";

export function BulkSettings(props: {
  globalPreset: BulkQualityPreset;
  setGlobalPreset: (v: BulkQualityPreset) => void;
  mutate: (fn: (prev: BulkItem[]) => BulkItem[]) => void;
  queueOptions: BulkQueueOptions;
  setQueueOptions: (v: BulkQueueOptions | ((p: BulkQueueOptions) => BulkQueueOptions)) => void;
  expandPlaylists: boolean;
  setExpandPlaylists: (v: boolean) => void;
  playlistLimit: number;
  setPlaylistLimit: (v: number) => void;
  outputTemplate: string;
  setOutputTemplate: (v: string) => void;
  sampleItem?: BulkItem;
}) {
  const [sanitizationMode, setSanitizationMode] = useState<FilenameSanitizationMode>("standard");
  const templateError = validateOutputTemplate(props.outputTemplate);
  const previewName = renderOutputTemplate(props.outputTemplate, {
    title: props.sampleItem?.title || "How Rust Ownership Works — Part 1!",
    id: props.sampleItem?.id || "dQw4w9WgXcQ",
    author: props.sampleItem?.author || "Fireship",
    channelId: "UCsBjURrPoezykLs9EqgamOA",
    ext: props.globalPreset === "audio" ? "m4a" : props.globalPreset === "transcript" ? "zip" : "mp4",
    preset: props.globalPreset,
    index: props.sampleItem?.collectionIndex ?? 1,
    playlist: props.sampleItem?.collectionTitle || "Watch Later",
    sanitizationMode,
  });

  return (
    <div className="mt-4 pt-4 border-t border-border/60 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4 text-xs">
      <div>
        <label htmlFor="bulk-settings-quality" className="text-subtle font-medium block mb-1">Quality Preset</label>
        <select
          id="bulk-settings-quality"
          aria-label="Quality preset"
          value={props.globalPreset}
          onChange={(e) => {
            const p = e.target.value as BulkQualityPreset;
            props.setGlobalPreset(p);
            props.mutate((prev) => prev.map((i) => ({ ...i, preset: p })));
          }}
          className="w-full rounded-md border border-border bg-elevated px-2.5 py-1.5 text-fg text-xs focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value="4k">4K Ultra HD (2160p)</option>
          <option value="1080p">1080p Full HD</option>
          <option value="720p">720p HD</option>
          <option value="360p">360p Compact</option>
          <option value="audio">Audio Only</option>
          <option value="transcript">Subtitles Only (ZIP)</option>
        </select>
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="bulk-settings-filename" className="text-subtle font-medium block mb-1">Filename template</label>
        <input
          id="bulk-settings-filename"
          aria-label="Filename template"
          value={props.outputTemplate}
          onChange={(e) => props.setOutputTemplate(e.target.value)}
          placeholder="{title}.{ext}"
          aria-invalid={templateError ? true : undefined}
          className="w-full rounded-md border border-border bg-elevated px-2.5 py-1.5 text-fg text-xs font-mono focus:outline-none focus:ring-1 focus:ring-accent"
        />
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {OUTPUT_TEMPLATE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => props.setOutputTemplate(p.template)}
              className="rounded border border-border bg-elevated/70 px-1.5 py-0.5 font-mono text-[10px] text-muted hover:border-accent/40 hover:text-fg cursor-pointer"
            >
              {p.label}
            </button>
          ))}
          <select
            aria-label="Filename sanitization mode"
            value={sanitizationMode}
            onChange={(e) => setSanitizationMode(e.target.value as FilenameSanitizationMode)}
            className="h-6 rounded border border-border bg-elevated px-1.5 font-mono text-[10px] text-fg"
          >
            <option value="standard">Sanitize: Standard</option>
            <option value="ascii-slug">Sanitize: ASCII Slug</option>
            <option value="windows-strict">Sanitize: Windows Strict</option>
          </select>
        </div>
        <p className="mt-1.5 truncate rounded bg-surface/80 px-2 py-1 font-mono text-[11px] text-accent">
          Preview: {previewName}
        </p>
        <p className={templateError ? "mt-1 text-[11px] text-danger" : "mt-1 text-[11px] text-subtle"}>
          {templateError
            ? `${templateError}; downloads will use the default template.`
            : "Tokens: {title}, {id}, {author}, {channel_id}, {playlist}, {index}, {preset}, {date}, {month}, {year}, {ext}."}
        </p>
      </div>
      <div>
        <label htmlFor="bulk-settings-max" className="text-subtle font-medium block mb-1">Max Concurrency</label>
        <select
          id="bulk-settings-max"
          aria-label="Max concurrency"
          value={props.queueOptions.maxConcurrency}
          onChange={(e) => props.setQueueOptions((prev) => ({ ...prev, maxConcurrency: Number(e.target.value) }))}
          className="w-full rounded-md border border-border bg-elevated px-2.5 py-1.5 text-fg text-xs focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value={1}>1 (Safest — Single Stream)</option>
          <option value={2}>2 (Recommended — Fast & Safe)</option>
          <option value={3}>3 (High Throughput)</option>
        </select>
      </div>
      <div>
        <label htmlFor="bulk-settings-stagger" className="text-subtle font-medium block mb-1">Stagger Delay (Anti-Burst)</label>
        <select
          id="bulk-settings-stagger"
          aria-label="Stagger delay"
          value={props.queueOptions.staggerDelayMs}
          onChange={(e) => props.setQueueOptions((prev) => ({ ...prev, staggerDelayMs: Number(e.target.value) }))}
          className="w-full rounded-md border border-border bg-elevated px-2.5 py-1.5 text-fg text-xs focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value={1000}>1.0s (Fast)</option>
          <option value={1800}>1.8s (Recommended)</option>
          <option value={3000}>3.0s (Strict Rate Limit Protection)</option>
        </select>
      </div>
      <div>
        <label htmlFor="bulk-settings-collection" className="text-subtle font-medium block mb-1">Collection Limit</label>
        <select
          id="bulk-settings-collection"
          aria-label="Collection item limit"
          value={props.playlistLimit}
          onChange={(e) => props.setPlaylistLimit(Number(e.target.value))}
          className="w-full rounded-md border border-border bg-elevated px-2.5 py-1.5 text-fg text-xs focus:outline-none focus:ring-1 focus:ring-accent"
        >
          <option value={50}>50 items</option>
          <option value={100}>100 items</option>
          <option value={200}>200 items</option>
          <option value={500}>500 items (max)</option>
        </select>
      </div>
      <div>
        <label htmlFor="bulk-settings-expansion" className="text-subtle font-medium block mb-1">Collection Expansion</label>
        <label className="flex items-center gap-2 mt-2 cursor-pointer text-fg">
          <input
            id="bulk-settings-expansion"
            type="checkbox"
            checked={props.expandPlaylists}
            onChange={(e) => props.setExpandPlaylists(e.target.checked)}
            className="rounded border-border text-accent focus:ring-accent size-4"
          />
          Expand playlists and channels
        </label>
      </div>
      <p className="sm:col-span-2 lg:col-span-3 xl:col-span-6 text-[11px] text-subtle">
        Queue selections, filename settings, and the duplicate archive are stored locally in this browser for the current account. They do not sync across devices.
      </p>
    </div>
  );
}

import { copyWithNotice } from "@/lib/clipboard";
import { useEffect, useId, useState } from "react";
import { Activity, Copy, Gauge, Link2, RotateCcw, SlidersHorizontal, Volume2 } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import {
  collectClientDiagnostics,
  formatSanitizedDiagnosticsReport,
  type ClientDiagnostics,
} from "@/lib/client-diagnostics";
import { playCompletionChime, runQuickBandwidthSelfTest } from "@/lib/completion-feedback";
import { extractYoutubeLinksFromProse } from "@/lib/bulk-tools";
import {
  DEFAULT_PREFERENCES,
  usePreferencesStore,
  type AccentPalette,
  type CodecPreference,
  type DensityPreference,
  type FontScale,
  type QualityCeiling,
  type ThemePreference,
} from "@/lib/preferences-store";
import { canonicalizeYoutubeUrl, parseUrlTimestamp } from "@/lib/url-tools";
import { YOUTUBE_TRANSLATE_LANGUAGES } from "@/lib/youtube-translate";
import { cn } from "@/lib/utils";

const QUALITIES: { id: QualityCeiling; label: string }[] = [
  { id: "best", label: "Best" },
  { id: "4k", label: "4K" },
  { id: "1080p", label: "1080p" },
  { id: "720p", label: "720p" },
  { id: "480p", label: "480p" },
  { id: "audio", label: "Audio" },
];

const CODECS: { id: CodecPreference; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "H.264", label: "H.264" },
  { id: "VP9", label: "VP9" },
  { id: "AV1", label: "AV1" },
];

const THEMES: { id: ThemePreference; label: string }[] = [
  { id: "dark", label: "Dusk" },
  { id: "landscape", label: "Dusk Landscape" },
  { id: "light", label: "Light" },
  { id: "system", label: "System" },
];

const DENSITIES: { id: DensityPreference; label: string }[] = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
];

const ACCENTS: { id: AccentPalette; label: string; swatch: string }[] = [
  { id: "amber", label: "Amber", swatch: "var(--palette-amber)" },
  { id: "crimson", label: "Crimson", swatch: "var(--palette-crimson)" },
  { id: "emerald", label: "Emerald", swatch: "var(--palette-emerald)" },
  { id: "cobalt", label: "Cobalt", swatch: "var(--palette-cobalt)" },
  { id: "violet", label: "Violet", swatch: "var(--palette-violet)" },
];

const FONT_SCALES: { id: FontScale; label: string }[] = [
  { id: "sm", label: "94%" },
  { id: "md", label: "100%" },
  { id: "lg", label: "106%" },
];

const SPEEDS = [10, 25, 50, 100, 250, 500];

const fieldLabel = "mb-1.5 block font-mono text-xs uppercase tracking-wider text-muted";

function PreferenceChoices<T extends string | number>({
  label,
  options,
  value,
  onChange,
  layout = "grid grid-cols-2 @[16rem]:grid-cols-3",
}: {
  label: string;
  options: { id: T; label: string; swatch?: string }[];
  value: T;
  onChange: (id: T) => void;
  layout?: string;
}) {
  const name = useId();

  return (
    <fieldset className="min-w-0">
      <legend className={fieldLabel}>{label}</legend>
      <div className={cn("gap-1.5", layout)}>
        {options.map((option) => (
          <label
            key={option.id}
            className={cn(
              "flex min-h-[44px] grow cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md border px-1 py-1 text-sm transition-colors select-none",
              value === option.id
                ? "border-accent bg-accent/15 text-fg"
                : "border-border bg-elevated/50 text-muted hover:text-fg",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={value === option.id}
              onChange={() => onChange(option.id)}
              className="size-4 shrink-0 cursor-pointer"
            />
            {option.swatch && (
              <span
                aria-hidden="true"
                className="size-3 shrink-0 rounded-full"
                style={{ backgroundColor: option.swatch }}
              />
            )}
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ThemeChoices() {
  const theme = usePreferencesStore((s) => s.theme);
  const update = usePreferencesStore((s) => s.update);
  return (
    <PreferenceChoices
      label="Theme"
      options={THEMES}
      value={theme}
      onChange={(next) => update({ theme: next })}
      layout="grid grid-cols-2"
    />
  );
}

export function PreferencesPanel() {
  const prefs = usePreferencesStore();
  const captionLanguageId = useId();
  const [showDiag, setShowDiag] = useState(false);
  const [diag, setDiag] = useState<ClientDiagnostics | null>(null);
  const [testingSpeed, setTestingSpeed] = useState(false);
  // Keep a measured value available even after switching to a preset.
  const [measuredSpeed, setMeasuredSpeed] = useState(prefs.bandwidthMbps);
  const [showSandbox, setShowSandbox] = useState(false);
  const [sandboxRaw, setSandboxRaw] = useState("");
  const speeds = [...new Set([...SPEEDS, measuredSpeed, prefs.bandwidthMbps])].sort((a, b) => a - b);

  useEffect(() => {
    if (!showDiag || diag) return;
    void collectClientDiagnostics().then(setDiag);
  }, [showDiag, diag]);

  const cleanedSandboxLinks = showSandbox && sandboxRaw.trim()
    ? extractYoutubeLinksFromProse(sandboxRaw).map((rawUrl) => {
        const idMatch = rawUrl.match(/[?&]v=([A-Za-z0-9_-]{11})/);
        const ts = parseUrlTimestamp(rawUrl);
        return {
          raw: rawUrl,
          id: idMatch?.[1] ?? null,
          cleanWatch: idMatch ? canonicalizeYoutubeUrl(idMatch[1], { timestampSec: ts }) ?? rawUrl : rawUrl,
          shortUrl: idMatch ? canonicalizeYoutubeUrl(idMatch[1], { short: true, timestampSec: ts }) ?? rawUrl : rawUrl,
        };
      })
    : [];

  return (
    <div className={cn("@container text-sm", prefs.density === "compact" ? "space-y-3" : "space-y-4")}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="size-4 shrink-0 text-accent" />
          <div>
            <h2 className="font-display text-lg tracking-[var(--tracking-tight)] text-fg leading-none">
              Smart defaults
            </h2>
            <p className="mt-1 text-xs text-muted">
              Applied automatically whenever you resolve a link.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-[44px] px-2 text-sm text-muted hover:text-fg"
          onClick={() => {
            prefs.reset();
            setMeasuredSpeed(DEFAULT_PREFERENCES.bandwidthMbps);
          }}
        >
          <RotateCcw className="size-3 mr-1" />
          Reset
        </Button>
      </div>

      <PreferenceChoices
        label="Default quality ceiling"
        options={QUALITIES}
        value={prefs.preferredMaxQuality}
        onChange={(preferredMaxQuality) => prefs.update({ preferredMaxQuality })}
      />

      <PreferenceChoices
        label="Preferred video codec"
        options={CODECS}
        value={prefs.preferredCodec}
        onChange={(preferredCodec) => prefs.update({ preferredCodec })}
        layout="grid grid-cols-2 @[20rem]:grid-cols-4"
      />

      <div>
        <label className={fieldLabel} htmlFor={captionLanguageId}>
          Preferred caption language
        </label>
        <select
          id={captionLanguageId}
          aria-describedby={`${captionLanguageId}-hint`}
          value={prefs.preferredCaptionLang || "en"}
          onChange={(event) => prefs.update({ preferredCaptionLang: event.target.value })}
          className="min-h-[44px] w-full rounded-lg border border-border bg-elevated px-2 py-1.5 text-sm text-fg"
        >
          {prefs.preferredCaptionLang && !YOUTUBE_TRANSLATE_LANGUAGES.some(lang => lang.code === prefs.preferredCaptionLang) && (
            <option value={prefs.preferredCaptionLang}>{prefs.preferredCaptionLang}</option>
          )}
          {YOUTUBE_TRANSLATE_LANGUAGES.map(lang => (
            <option key={lang.code} value={lang.code}>{lang.name}</option>
          ))}
        </select>
        <p id={`${captionLanguageId}-hint`} className="mt-1 text-xs text-muted">
          Transcript Studio uses this track when available. A language in the link takes priority.
        </p>
      </div>

      <PreferenceChoices
        label="Density"
        options={DENSITIES}
        value={prefs.density}
        onChange={(density) => prefs.update({ density })}
        layout="flex flex-wrap"
      />

      <PreferenceChoices
        label="Accent palette"
        options={ACCENTS}
        value={prefs.accentPalette}
        onChange={(accentPalette) => prefs.update({ accentPalette })}
        layout="flex flex-wrap [&>label]:basis-28"
      />

      <PreferenceChoices
        label="Text scale"
        options={FONT_SCALES}
        value={prefs.fontScale}
        onChange={(fontScale) => prefs.update({ fontScale })}
      />

      <div>
        <PreferenceChoices
          label="ETA speed reference"
          options={speeds.map((id) => ({ id, label: `${id} Mbps` }))}
          value={prefs.bandwidthMbps}
          onChange={(bandwidthMbps) => prefs.update({ bandwidthMbps })}
          layout="flex flex-wrap [&>label]:basis-28"
        />
        <button
          type="button"
          aria-disabled={testingSpeed}
          onClick={async () => {
            if (testingSpeed) return;
            setTestingSpeed(true);
            try {
              const res = await runQuickBandwidthSelfTest();
              prefs.update({ bandwidthMbps: res.mbps });
              setMeasuredSpeed(res.mbps);
              toast.success(`Measured ~${res.mbps} Mbps (${res.source}).`);
            } finally {
              setTestingSpeed(false);
            }
          }}
          className="mt-1.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-3 text-fg hover:bg-accent/20 aria-disabled:opacity-50"
        >
          <Gauge className="size-4" />
          {testingSpeed ? "Testing…" : "Test speed"}
        </button>
      </div>

      <div className="border-t border-border/60 pt-3">
        <p className={fieldLabel}>
          Workflow automation
        </p>
        {(
          [
            ["autoPasteFetch", "Auto-fetch when pasting a YouTube link"],
            ["defaultEmbedMetadata", "Embed metadata by default"],
            ["defaultEmbedChapters", "Embed chapters by default"],
            ["defaultEmbedThumbnail", "Embed cover thumbnail by default"],
            ["defaultRemoveSponsorblock", "Remove SponsorBlock segments by default"],
            ["completionSound", "Play gentle completion chime when batch finishes"],
            ["highContrast", "High-contrast borders & typography"],
            ["reducedMotion", "Reduced motion (disable transitions & animations)"],
          ] as const
        ).map(([key, label]) => (
          <div key={key} className="flex items-center gap-2">
            <label className="flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center gap-2 rounded-md px-1.5 py-1 text-fg hover:bg-elevated/50">
              <input
                type="checkbox"
                checked={prefs[key]}
                onChange={(e) => prefs.update({ [key]: e.target.checked })}
                className="size-4 shrink-0 cursor-pointer rounded border-border"
              />
              {label}
            </label>
            {key === "completionSound" ? (
              <button
                type="button"
                onClick={() => playCompletionChime("success")}
                aria-label="Preview completion chime"
                className="inline-flex min-h-[44px] items-center gap-1 rounded border border-border bg-surface px-2 text-muted hover:text-fg"
              >
                <Volume2 className="size-4" />
                Test
              </button>
            ) : null}
          </div>
        ))}
      </div>

      {/* URL Cleaner & Batch Parser Sandbox */}
      <div className="border-t border-border/60 pt-3 space-y-2">
        <button
          type="button"
          aria-expanded={showSandbox}
          onClick={() => setShowSandbox((v) => !v)}
          className="inline-flex min-h-[44px] items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-muted hover:text-fg"
        >
          <Link2 className="size-3 text-accent" />
          URL Cleaner & Batch Parser {showSandbox ? "▾" : "▸"}
        </button>
        {showSandbox ? (
          <div className="space-y-2 rounded-lg border border-border bg-elevated/40 p-2.5">
            <textarea
              rows={3}
              value={sandboxRaw}
              onChange={(e) => setSandboxRaw(e.target.value)}
              placeholder="Paste messy YouTube links, Shorts, emails, or Markdown… Tracking params (?si=, ?pp=, ?feature=) are stripped automatically."
              aria-label="URL cleaner sandbox input"
              className="w-full rounded border border-border bg-surface p-2 font-mono text-sm text-fg focus:ring-1 focus:ring-accent"
            />
            {cleanedSandboxLinks.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted">
                  <span className="font-mono">{cleanedSandboxLinks.length} clean link(s)</span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void copyWithNotice(cleanedSandboxLinks.map((l) => l.cleanWatch).join("\n"), "Copied clean watch URLs.");
                      }}
                      className="min-h-[44px] text-sm text-accent hover:underline"
                    >
                      Copy watch URLs
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void copyWithNotice(cleanedSandboxLinks.map((l) => l.shortUrl).join("\n"), "Copied short youtu.be URLs.");
                      }}
                      className="min-h-[44px] text-sm text-accent hover:underline"
                    >
                      Copy youtu.be
                    </button>
                  </div>
                </div>
                <div className="max-h-28 overflow-y-auto rounded bg-surface/80 p-1.5 font-mono text-xs text-fg space-y-0.5">
                  {cleanedSandboxLinks.map((l, idx) => (
                    <div key={`${l.cleanWatch}-${idx}`} className="wrap-anywhere">{l.cleanWatch}</div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Client Capability Diagnostics & Sanitized Report */}
      <div className="border-t border-border/60 pt-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            aria-expanded={showDiag}
            onClick={() => setShowDiag((v) => !v)}
            className="inline-flex min-h-[44px] items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-muted hover:text-fg"
          >
            <Activity className="size-3 text-accent" />
            Browser diagnostics {showDiag ? "▾" : "▸"}
          </button>
          {diag ? (
            <button
              type="button"
              onClick={() => {
                void copyWithNotice(formatSanitizedDiagnosticsReport(diag), "Copied sanitized diagnostics JSON (no cookies/URLs).");
              }}
              className="inline-flex min-h-[44px] items-center gap-1 text-sm text-accent hover:underline"
            >
              <Copy className="size-2.5" />
              Copy report
            </button>
          ) : null}
        </div>
        {showDiag && diag ? (
          <div className="grid gap-1 rounded-lg border border-border bg-elevated/40 p-2 font-mono text-xs @[23rem]:grid-cols-2">
            {(
              [
                ["WebAssembly", diag.webAssembly],
                ["SharedArrayBuffer", diag.sharedArrayBuffer],
                ["Cross-Origin Isol.", diag.crossOriginIsolated],
                ["IndexedDB", diag.indexedDb],
                ["Save File Picker", diag.fileSystemAccess],
                ["WebCodecs", diag.webCodecs],
                ["MediaSource", diag.mediaSource],
                ["Persisted Storage", diag.persistedStorage],
              ] as const
            ).map(([label, ok]) => (
              <div key={label} className="flex items-center justify-between gap-1 px-1">
                <span className="wrap-anywhere text-muted">{label}</span>
                <span className={ok ? "text-success" : "text-subtle"}>{ok ? "OK" : "No"}</span>
              </div>
            ))}
            {diag.storageQuotaMb != null ? (
              <div className="col-span-full border-t border-border/50 pt-1 mt-0.5 px-1 text-subtle">
                Storage: {diag.storageUsageMb ?? 0} MB / {diag.storageQuotaMb} MB · Cores: {diag.hardwareConcurrency ?? "?"}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

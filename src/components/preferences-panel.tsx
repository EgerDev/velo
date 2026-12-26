import { copyWithNotice } from "@/lib/clipboard";
import { useEffect, useState } from "react";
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
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "system", label: "System" },
];

const DENSITIES: { id: DensityPreference; label: string }[] = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
];

const ACCENTS: { id: AccentPalette; label: string; swatch: string }[] = [
  { id: "amber", label: "Amber", swatch: "#e0a43c" },
  { id: "crimson", label: "Crimson", swatch: "#f05a5a" },
  { id: "emerald", label: "Emerald", swatch: "#38c98a" },
  { id: "cobalt", label: "Cobalt", swatch: "#5ba4ff" },
  { id: "violet", label: "Violet", swatch: "#b78cff" },
];

const FONT_SCALES: { id: FontScale; label: string }[] = [
  { id: "sm", label: "94%" },
  { id: "md", label: "100%" },
  { id: "lg", label: "106%" },
];

const SPEEDS = [10, 25, 50, 100, 250, 500];

export function PreferencesPanel() {
  const prefs = usePreferencesStore();
  const [showDiag, setShowDiag] = useState(false);
  const [diag, setDiag] = useState<ClientDiagnostics | null>(null);
  const [testingSpeed, setTestingSpeed] = useState(false);
  const [showSandbox, setShowSandbox] = useState(false);
  const [sandboxRaw, setSandboxRaw] = useState("");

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
    <div className="space-y-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="size-4 text-accent" />
          <div>
            <h2 className="font-display text-lg tracking-[var(--tracking-tight)] text-fg leading-none">
              Smart defaults
            </h2>
            <p className="mt-1 text-[11px] text-muted">
              Applied automatically whenever you resolve a link.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-[11px] text-subtle hover:text-fg"
          onClick={() => prefs.reset()}
        >
          <RotateCcw className="size-3 mr-1" />
          Reset
        </Button>
      </div>

      <div>
        <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
          Default quality ceiling
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {QUALITIES.map((q) => (
            <button
              key={q.id}
              type="button"
              onClick={() => prefs.update({ preferredMaxQuality: q.id })}
              className={cn(
                "rounded-lg border px-2 py-1.5 font-mono text-[11px] transition-colors cursor-pointer",
                prefs.preferredMaxQuality === q.id
                  ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                  : "border-border bg-elevated/50 text-muted hover:text-fg",
              )}
            >
              {q.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
          Preferred video codec
        </p>
        <div className="grid grid-cols-4 gap-1.5">
          {CODECS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => prefs.update({ preferredCodec: c.id })}
              className={cn(
                "rounded-lg border px-2 py-1.5 font-mono text-[11px] transition-colors cursor-pointer",
                prefs.preferredCodec === c.id
                  ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                  : "border-border bg-elevated/50 text-muted hover:text-fg",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <label className="block">
        <span className="mb-1.5 block font-mono text-[10px] uppercase tracking-wider text-subtle">
          Preferred caption language
        </span>
        <select
          value={prefs.preferredCaptionLang || "en"}
          onChange={(event) => prefs.update({ preferredCaptionLang: event.target.value })}
          className="w-full rounded-lg border border-border bg-elevated px-2 py-1.5 text-xs text-fg"
        >
          {prefs.preferredCaptionLang && !YOUTUBE_TRANSLATE_LANGUAGES.some(lang => lang.code === prefs.preferredCaptionLang) && (
            <option value={prefs.preferredCaptionLang}>{prefs.preferredCaptionLang}</option>
          )}
          {YOUTUBE_TRANSLATE_LANGUAGES.map(lang => (
            <option key={lang.code} value={lang.code}>{lang.name}</option>
          ))}
        </select>
        <span className="mt-1 block text-[11px] text-muted">
          Transcript Studio uses this track when available. A language in the link takes priority.
        </span>
      </label>

      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            Theme
          </p>
          <div className="grid grid-cols-3 gap-1">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => prefs.update({ theme: t.id })}
                className={cn(
                  "rounded-md border px-1.5 py-1 text-[11px] transition-colors cursor-pointer",
                  prefs.theme === t.id
                    ? "border-accent/50 bg-accent/15 text-accent font-medium"
                    : "border-border bg-elevated/50 text-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            Density
          </p>
          <div className="grid grid-cols-2 gap-1">
            {DENSITIES.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => prefs.update({ density: d.id })}
                className={cn(
                  "rounded-md border px-1.5 py-1 text-[11px] transition-colors cursor-pointer",
                  prefs.density === d.id
                    ? "border-accent/50 bg-accent/15 text-accent font-medium"
                    : "border-border bg-elevated/50 text-muted hover:text-fg",
                )}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Accent Palette & Font Scale */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            Accent palette
          </p>
          <div className="flex items-center gap-1.5">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => prefs.update({ accentPalette: a.id })}
                aria-label={`Accent color ${a.label}`}
                title={a.label}
                className={cn(
                  "size-6 rounded-full border-2 transition-transform cursor-pointer",
                  prefs.accentPalette === a.id
                    ? "border-fg scale-110"
                    : "border-transparent opacity-80 hover:opacity-100",
                )}
                style={{ backgroundColor: a.swatch }}
              />
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
            Text scale
          </p>
          <div className="grid grid-cols-3 gap-1">
            {FONT_SCALES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => prefs.update({ fontScale: s.id })}
                className={cn(
                  "rounded-md border px-1.5 py-1 font-mono text-[10px] transition-colors cursor-pointer",
                  prefs.fontScale === s.id
                    ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                    : "border-border bg-elevated/50 text-muted hover:text-fg",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-subtle">
          <span>ETA speed reference</span>
          <div className="flex items-center gap-2">
            <span className="text-fg">{prefs.bandwidthMbps} Mbps</span>
            <button
              type="button"
              disabled={testingSpeed}
              onClick={async () => {
                setTestingSpeed(true);
                try {
                  const res = await runQuickBandwidthSelfTest();
                  prefs.update({ bandwidthMbps: res.mbps });
                  toast.success(`Measured ~${res.mbps} Mbps (${res.source}).`);
                } finally {
                  setTestingSpeed(false);
                }
              }}
              className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] normal-case text-accent hover:bg-accent/20 cursor-pointer disabled:opacity-50"
            >
              <Gauge className="size-2.5" />
              {testingSpeed ? "Testing…" : "Test speed"}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {SPEEDS.map((mbps) => (
            <button
              key={mbps}
              type="button"
              onClick={() => prefs.update({ bandwidthMbps: mbps })}
              className={cn(
                "rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer",
                prefs.bandwidthMbps === mbps
                  ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                  : "border-border bg-elevated/50 text-muted hover:text-fg",
              )}
            >
              {mbps}M
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5 border-t border-border/60 pt-3">
        <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">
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
          <label
            key={key}
            className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-fg hover:bg-elevated/50 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={prefs[key]}
                onChange={(e) => prefs.update({ [key]: e.target.checked })}
                className="size-3.5 rounded border-border accent-[var(--accent)]"
              />
              <span className="text-[11px]">{label}</span>
            </span>
            {key === "completionSound" ? (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  playCompletionChime("success");
                }}
                aria-label="Preview completion chime"
                className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[9px] text-muted hover:text-fg cursor-pointer"
              >
                <Volume2 className="inline size-2.5 mr-0.5" />
                Test
              </button>
            ) : null}
          </label>
        ))}
      </div>

      {/* URL Cleaner & Batch Parser Sandbox */}
      <div className="border-t border-border/60 pt-3 space-y-2">
        <button
          type="button"
          onClick={() => setShowSandbox((v) => !v)}
          className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle hover:text-fg cursor-pointer"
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
              className="w-full rounded border border-border bg-surface p-2 font-mono text-[11px] text-fg focus:outline-none focus:ring-1 focus:ring-accent"
            />
            {cleanedSandboxLinks.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted">
                  <span className="font-mono">{cleanedSandboxLinks.length} clean link(s)</span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void copyWithNotice(cleanedSandboxLinks.map((l) => l.cleanWatch).join("\n"), "Copied clean watch URLs.");
                      }}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      Copy watch URLs
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void copyWithNotice(cleanedSandboxLinks.map((l) => l.shortUrl).join("\n"), "Copied short youtu.be URLs.");
                      }}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      Copy youtu.be
                    </button>
                  </div>
                </div>
                <div className="max-h-28 overflow-y-auto rounded bg-surface/80 p-1.5 font-mono text-[10px] text-fg space-y-0.5">
                  {cleanedSandboxLinks.map((l, idx) => (
                    <div key={`${l.cleanWatch}-${idx}`} className="truncate">{l.cleanWatch}</div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Client Capability Diagnostics & Sanitized Report */}
      <div className="border-t border-border/60 pt-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowDiag((v) => !v)}
            className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle hover:text-fg cursor-pointer"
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
              className="inline-flex items-center gap-1 text-[10px] text-accent hover:underline cursor-pointer"
            >
              <Copy className="size-2.5" />
              Copy report
            </button>
          ) : null}
        </div>
        {showDiag && diag ? (
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-elevated/40 p-2 font-mono text-[10px]">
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
                <span className="text-muted truncate">{label}</span>
                <span className={ok ? "text-ok" : "text-subtle"}>{ok ? "OK" : "No"}</span>
              </div>
            ))}
            {diag.storageQuotaMb != null ? (
              <div className="col-span-2 border-t border-border/50 pt-1 mt-0.5 px-1 text-subtle">
                Storage: {diag.storageUsageMb ?? 0} MB / {diag.storageQuotaMb} MB · Cores: {diag.hardwareConcurrency ?? "?"}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

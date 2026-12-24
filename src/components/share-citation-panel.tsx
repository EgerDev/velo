import { useMemo, useState } from "react";
import { Check, Code2, Copy, Download, Link2, QrCode, Quote } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import type { ResolvedVideo, VideoPreset } from "@/lib/youtube";
import {
  buildVeloDeepLink,
  buildYoutubeEmbedHtml,
  canonicalizeYoutubeUrl,
  formatVideoCitation,
} from "@/lib/url-tools";
import { buildQrSvg } from "@/lib/qr-svg";
import { downloadTextFile } from "@/lib/download-file";
import { cn } from "@/lib/utils";

export function ShareCitationPanel(props: {
  video: ResolvedVideo;
  selected: VideoPreset | null;
  defaultTimestampSec?: number | null;
}) {
  const { video, selected } = props;
  const [includeTimestamp, setIncludeTimestamp] = useState(Boolean(props.defaultTimestampSec));
  const [timestampSec, setTimestampSec] = useState(Math.max(0, Math.floor(props.defaultTimestampSec ?? 0)));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qrTarget, setQrTarget] = useState<"youtube" | "velo">("youtube");
  const [showEmbed, setShowEmbed] = useState(false);
  const [embedNoCookie, setEmbedNoCookie] = useState(true);
  const [embedResponsive, setEmbedResponsive] = useState(true);
  const [embedAutoplay, setEmbedAutoplay] = useState(false);
  const [embedLoop, setEmbedLoop] = useState(false);
  const [embedHideControls, setEmbedHideControls] = useState(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "https://velo.local";
  const ts = includeTimestamp && timestampSec > 0 ? timestampSec : undefined;

  const outputs = useMemo(() => {
    const cleanUrl = canonicalizeYoutubeUrl(video.id, { timestampSec: ts }) ?? video.url;
    const shortUrl = canonicalizeYoutubeUrl(video.id, { timestampSec: ts, short: true }) ?? video.url;
    const deepLink = buildVeloDeepLink({
      origin,
      videoId: video.id,
      preset: selected?.id ?? undefined,
      timestampSec: ts,
    });
    const meta = { id: video.id, title: video.title, author: video.author, publishedAt: video.publishedAt };
    return {
      cleanUrl,
      shortUrl,
      deepLink,
      markdown: formatVideoCitation(meta, "markdown", ts),
      apa: formatVideoCitation(meta, "apa", ts),
      mla: formatVideoCitation(meta, "mla", ts),
      chicago: formatVideoCitation(meta, "chicago", ts),
      harvard: formatVideoCitation(meta, "harvard", ts),
      ieee: formatVideoCitation(meta, "ieee", ts),
      bibtex: formatVideoCitation(meta, "bibtex", ts),
      html: formatVideoCitation(meta, "html", ts),
    };
  }, [video, selected, origin, ts]);

  const embedCode = useMemo(
    () =>
      buildYoutubeEmbedHtml({
        videoId: video.id,
        title: video.title,
        privacyEnhanced: embedNoCookie,
        startSec: ts,
        autoplay: embedAutoplay,
        loop: embedLoop,
        hideControls: embedHideControls,
        responsive: embedResponsive,
      }),
    [video.id, video.title, embedNoCookie, ts, embedAutoplay, embedLoop, embedHideControls, embedResponsive],
  );

  const qrSvg = useMemo(() => {
    if (!showQr) return null;
    const payload = qrTarget === "youtube" ? outputs.shortUrl : outputs.deepLink;
    try {
      return buildQrSvg(payload, { pixelSize: 164 });
    } catch {
      return null;
    }
  }, [showQr, qrTarget, outputs.shortUrl, outputs.deepLink]);

  function copyValue(key: string, value: string, label: string) {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    toast.success(`Copied ${label}.`);
    window.setTimeout(() => setCopiedKey((p) => (p === key ? null : p)), 2000);
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-fg">
          <Quote className="size-3.5 text-accent" />
          Clean links, Velo deep links, QR, embed & academic citations
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
            <input
              type="checkbox"
              checked={includeTimestamp}
              onChange={(e) => setIncludeTimestamp(e.target.checked)}
              className="rounded border-border accent-[var(--accent)]"
            />
            Timestamp (sec)
            {includeTimestamp ? (
              <input
                type="number"
                min={0}
                max={video.duration || 86400}
                value={timestampSec}
                onChange={(e) => setTimestampSec(Math.max(0, Number(e.target.value) || 0))}
                aria-label="Share timestamp in seconds"
                className="h-6 w-16 rounded border border-border bg-elevated px-1.5 font-mono text-[11px] text-fg"
              />
            ) : null}
          </label>
          <button
            type="button"
            onClick={() => setShowEmbed((v) => !v)}
            aria-pressed={showEmbed}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
              showEmbed
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border bg-elevated text-muted hover:text-fg",
            )}
          >
            <Code2 className="size-3" />
            Embed
          </button>
          <button
            type="button"
            onClick={() => setShowQr((v) => !v)}
            aria-pressed={showQr}
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
              showQr
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-border bg-elevated text-muted hover:text-fg",
            )}
          >
            <QrCode className="size-3" />
            QR Code
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5">
        {(
          [
            ["clean", "Clean URL", outputs.cleanUrl],
            ["short", "youtu.be Link", outputs.shortUrl],
            ["deep", "Velo Deep Link", outputs.deepLink],
            ["md", "Markdown", outputs.markdown],
            ["html", "HTML <a>", outputs.html],
            ["apa", "APA", outputs.apa],
            ["mla", "MLA", outputs.mla],
            ["chicago", "Chicago", outputs.chicago],
            ["harvard", "Harvard", outputs.harvard],
            ["ieee", "IEEE", outputs.ieee],
            ["bib", "BibTeX", outputs.bibtex],
          ] as const
        ).map(([key, label, value]) => (
          <button
            key={key}
            type="button"
            onClick={() => copyValue(key, value, label)}
            className={cn(
              "inline-flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer",
              copiedKey === key
                ? "border-success/50 bg-success/10 text-success"
                : "border-border bg-elevated/60 text-fg hover:border-accent/40",
            )}
          >
            <span className="truncate font-medium">{label}</span>
            {copiedKey === key ? <Check className="size-3 shrink-0" /> : <Copy className="size-3 shrink-0 text-subtle" />}
          </button>
        ))}
      </div>

      {showEmbed ? (
        <div className="space-y-2.5 rounded-xl border border-border bg-elevated/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-fg">Responsive &lt;iframe&gt; Embed Builder</span>
            <button
              type="button"
              onClick={() => copyValue("embed", embedCode, "Embed HTML")}
              className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent/15 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/25 cursor-pointer"
            >
              {copiedKey === "embed" ? <Check className="size-3" /> : <Copy className="size-3" />}
              Copy Embed HTML
            </button>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-muted">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={embedNoCookie} onChange={(e) => setEmbedNoCookie(e.target.checked)} className="accent-[var(--accent)]" />
              Privacy (nocookie)
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={embedResponsive} onChange={(e) => setEmbedResponsive(e.target.checked)} className="accent-[var(--accent)]" />
              Responsive 16:9
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={embedAutoplay} onChange={(e) => setEmbedAutoplay(e.target.checked)} className="accent-[var(--accent)]" />
              Autoplay
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={embedLoop} onChange={(e) => setEmbedLoop(e.target.checked)} className="accent-[var(--accent)]" />
              Loop
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={embedHideControls} onChange={(e) => setEmbedHideControls(e.target.checked)} className="accent-[var(--accent)]" />
              Hide controls
            </label>
          </div>
          <pre className="overflow-x-auto rounded-lg border border-border/70 bg-bg/80 p-2 font-mono text-[10px] text-muted">
            {embedCode}
          </pre>
        </div>
      ) : null}

      {showQr && qrSvg ? (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-elevated/50 p-3">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
            alt={`QR code for ${qrTarget === "youtube" ? "YouTube link" : "Velo deep link"}`}
            className="size-36 rounded-lg border border-border bg-white p-1 shrink-0"
          />
          <div className="space-y-2 min-w-0 flex-1">
            <p className="font-medium text-fg">Scan to open on phone or tablet</p>
            <div className="flex flex-wrap gap-1.5">
              {(["youtube", "velo"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setQrTarget(mode)}
                  className={cn(
                    "rounded-md border px-2 py-1 text-[11px] cursor-pointer",
                    qrTarget === mode
                      ? "border-accent/50 bg-accent/15 text-accent font-medium"
                      : "border-border bg-surface text-muted hover:text-fg",
                  )}
                >
                  {mode === "youtube" ? "youtu.be Link" : "Velo Deep Link"}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  downloadTextFile(qrSvg, `${video.id}-qr-${qrTarget}.svg`, "image/svg+xml;charset=utf-8");
                  toast.success("Downloaded QR code SVG.");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-fg hover:border-accent/40 cursor-pointer"
              >
                <Download className="size-3" />
                Save .SVG
              </button>
            </div>
            <p className="truncate font-mono text-[10px] text-subtle">
              {qrTarget === "youtube" ? outputs.shortUrl : outputs.deepLink}
            </p>
          </div>
        </div>
      ) : null}

      <div className="rounded-lg border border-border/70 bg-bg/70 px-2.5 py-2 font-mono text-[10px] text-muted flex items-center gap-2 overflow-x-auto">
        <Link2 className="size-3 shrink-0 text-accent" />
        <span className="truncate">{outputs.deepLink}</span>
      </div>
    </div>
  );
}

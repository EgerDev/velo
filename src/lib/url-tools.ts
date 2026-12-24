import { cleanYoutubeInput, parsePlaylistId, parseVideoId, youtubeWatchUrl } from "./youtube-parse.ts";

const HMS_RE = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i;

/**
 * Parse a YouTube timestamp parameter value (`90`, `90s`, `1m30s`, `1h2m3s`).
 * Returns integer seconds >= 0, or null when missing/unparseable.
 */
export function parseTimestampParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }
  const hms = trimmed.match(HMS_RE);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    const h = Number(hms[1] || 0);
    const m = Number(hms[2] || 0);
    const s = Number(hms[3] || 0);
    const total = h * 3600 + m * 60 + s;
    return Number.isFinite(total) && total >= 0 ? total : null;
  }
  return null;
}

/**
 * Extract an embedded start timestamp (in seconds) from a YouTube URL.
 * Supports `?t=`, `&t=`, `?start=`, and `#t=` across watch, youtu.be, embed, and live links.
 */
export function parseUrlTimestamp(input: string): number | null {
  const raw = cleanYoutubeInput(input);
  if (!raw || (!raw.includes("?") && !raw.includes("#") && !raw.includes("&"))) return null;
  const withProto = /^https?:\/\//i.test(raw) ? raw : raw.includes("youtube") || raw.includes("youtu.be") ? `https://${raw}` : raw;
  try {
    const url = new URL(withProto);
    const fromQuery = parseTimestampParam(url.searchParams.get("t")) ?? parseTimestampParam(url.searchParams.get("start"));
    if (fromQuery !== null) return fromQuery;
    if (url.hash) {
      const hashBody = url.hash.replace(/^#/, "");
      const hashParams = new URLSearchParams(hashBody.includes("=") ? hashBody : `t=${hashBody}`);
      const fromHash = parseTimestampParam(hashParams.get("t"));
      if (fromHash !== null) return fromHash;
    }
    return null;
  } catch {
    return null;
  }
}

export type CanonicalUrlOptions = {
  /** Include a `?t=` / `&t=` timestamp (integer seconds > 0). Pass `false` to strip existing timestamp. */
  timestampSec?: number | false | null;
  /** Prefer `https://youtu.be/<id>` short form. */
  short?: boolean;
  /** Preserve a valid playlist `list=` param when present. */
  keepPlaylist?: boolean;
};

/**
 * Strip tracking parameters (`si`, `pp`, `feature`, `ab_channel`, `utm_*`, etc.)
 * and return a clean canonical YouTube link.
 */
export function canonicalizeYoutubeUrl(input: string, opts: CanonicalUrlOptions = {}): string | null {
  const id = parseVideoId(input);
  if (!id) {
    const listId = parsePlaylistId(input);
    return listId ? `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}` : null;
  }

  const detectedTs = opts.timestampSec === undefined ? parseUrlTimestamp(input) : opts.timestampSec === false ? null : opts.timestampSec;
  const ts = typeof detectedTs === "number" && Number.isFinite(detectedTs) && detectedTs > 0 ? Math.floor(detectedTs) : null;
  const listId = opts.keepPlaylist ? parsePlaylistId(input) : null;

  if (opts.short) {
    const params = new URLSearchParams();
    if (listId) params.set("list", listId);
    if (ts !== null) params.set("t", String(ts));
    const qs = params.toString();
    return `https://youtu.be/${id}${qs ? `?${qs}` : ""}`;
  }

  const url = new URL(youtubeWatchUrl(id));
  if (listId) url.searchParams.set("list", listId);
  if (ts !== null) url.searchParams.set("t", String(ts));
  return url.toString();
}

export type VeloDeepLinkOptions = {
  origin: string;
  videoId?: string | null;
  tab?: "single" | "bulk" | "transcript" | "watch" | "tools";
  preset?: string | null;
  lang?: string | null;
  timestampSec?: number | null;
  batchIds?: string[];
};

/** Build a clean shareable Velo deep link for opening a video, preset, timestamp, or batch queue. */
export function buildVeloDeepLink(opts: VeloDeepLinkOptions): string {
  const base = opts.origin.replace(/\/+$/, "") || "https://velo.app";
  const url = new URL(`${base}/`);
  if (opts.tab && opts.tab !== "single") url.searchParams.set("tab", opts.tab);
  if (opts.videoId) {
    const watch = canonicalizeYoutubeUrl(opts.videoId, {
      timestampSec: opts.timestampSec ?? null,
    });
    if (watch) url.searchParams.set("url", watch);
  }
  if (opts.preset) url.searchParams.set("preset", opts.preset);
  if (opts.lang) url.searchParams.set("lang", opts.lang);
  if (opts.batchIds?.length) {
    url.searchParams.set("batch", opts.batchIds.slice(0, 50).join(","));
  }
  return url.toString();
}

export type CitationStyle =
  | "markdown"
  | "html"
  | "plain"
  | "timestamped"
  | "apa"
  | "bibtex"
  | "mla"
  | "chicago"
  | "harvard"
  | "ieee";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeMarkdownLabel(value: string): string {
  return value.replace(/[[\]]/g, "\\$&");
}

function formatClockBrief(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

/** Generate a clean shareable citation for notes, docs, Markdown, or HTML. */
export function formatVideoCitation(
  video: { id: string; title: string; author: string; publishedAt?: string | null },
  style: CitationStyle,
  timestampSec?: number | null,
): string {
  const ts = typeof timestampSec === "number" && Number.isFinite(timestampSec) && timestampSec > 0
    ? Math.floor(timestampSec)
    : null;
  const href = canonicalizeYoutubeUrl(video.id, { timestampSec: ts, short: style === "timestamped" }) ?? youtubeWatchUrl(video.id);
  const year = video.publishedAt ? new Date(video.publishedAt).getUTCFullYear() : null;
  const yearSuffix = year && Number.isFinite(year) ? ` (${year})` : "";

  switch (style) {
    case "markdown":
      return `[${escapeMarkdownLabel(video.title)}](${href}) — ${video.author}${yearSuffix}`;
    case "html":
      return `<a href="${escapeHtmlAttr(href)}">${escapeHtmlAttr(video.title)}</a> — ${escapeHtmlAttr(video.author)}${yearSuffix}`;
    case "timestamped":
      return ts !== null
        ? `[${formatClockBrief(ts)}] ${video.title} — ${href}`
        : `${video.title} — ${href}`;
    case "apa": {
      const dateStr = year && Number.isFinite(year) ? String(year) : "n.d.";
      return `${video.author}. (${dateStr}). ${video.title} [Video]. YouTube. ${href}`;
    }
    case "bibtex": {
      const citeKey = `${video.author.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12) || "youtube"}_${video.id}`;
      const yr = year && Number.isFinite(year) ? String(year) : new Date().getUTCFullYear().toString();
      return `@online{${citeKey},\n  author = {${video.author}},\n  title = {${video.title}},\n  year = {${yr}},\n  url = {${href}},\n  organization = {YouTube}\n}`;
    }
    case "mla": {
      const yr = year && Number.isFinite(year) ? String(year) : "n.d.";
      return `"${video.title}." YouTube, uploaded by ${video.author}, ${yr}, ${href}.`;
    }
    case "chicago": {
      const yr = year && Number.isFinite(year) ? String(year) : "n.d.";
      return `${video.author}. "${video.title}." YouTube video, ${yr}. ${href}.`;
    }
    case "harvard": {
      const yr = year && Number.isFinite(year) ? String(year) : "n.d.";
      return `${video.author} (${yr}) '${video.title}', YouTube. Available at: ${href}.`;
    }
    case "ieee": {
      const yr = year && Number.isFinite(year) ? String(year) : "n.d.";
      return `${video.author}, "${video.title}," YouTube, ${yr}. [Online]. Available: ${href}`;
    }
    case "plain":
    default:
      return `${video.title} — ${video.author}${yearSuffix} (${href})`;
  }
}

export type YoutubeEmbedOptions = {
  videoId: string;
  title?: string;
  privacyEnhanced?: boolean;
  startSec?: number | null;
  autoplay?: boolean;
  loop?: boolean;
  hideControls?: boolean;
  responsive?: boolean;
};

/** Build a clean, optionally responsive YouTube `<iframe>` embed snippet. */
export function buildYoutubeEmbedHtml(opts: YoutubeEmbedOptions): string {
  const host = opts.privacyEnhanced !== false ? "https://www.youtube-nocookie.com" : "https://www.youtube.com";
  const params = new URLSearchParams({ rel: "0" });
  if (opts.startSec && Number.isFinite(opts.startSec) && opts.startSec > 0) {
    params.set("start", String(Math.floor(opts.startSec)));
  }
  if (opts.autoplay) params.set("autoplay", "1");
  if (opts.loop) {
    params.set("loop", "1");
    params.set("playlist", opts.videoId);
  }
  if (opts.hideControls) params.set("controls", "0");
  const src = `${host}/embed/${encodeURIComponent(opts.videoId)}?${params.toString()}`;
  const titleAttr = escapeHtmlAttr(opts.title || "YouTube video player");
  const iframe = `<iframe src="${escapeHtmlAttr(src)}" title="${titleAttr}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen${opts.responsive ? ' style="position:absolute;inset:0;width:100%;height:100%;border:0"' : ' width="560" height="315" style="border:0"'}></iframe>`;
  if (!opts.responsive) return iframe;
  return `<div style="position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:12px">${iframe}</div>`;
}

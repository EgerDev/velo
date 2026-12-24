import type { ResolvedVideo, VideoFormat, VideoPreset } from "./youtube-types.ts";

export type LinkCategory = "code" | "social" | "sponsor" | "media" | "other";

export type ExtractedLink = {
  url: string;
  host: string;
  label: string;
  category?: LinkCategory;
};

const CODE_HOSTS = /(^|\.)(github\.com|gitlab\.com|codeberg\.org|npmjs\.com|pypi\.org|crates\.io|docs\.|developer\.|stackoverflow\.com|huggingface\.co|arxiv\.org|wikipedia\.org)$/i;
const SOCIAL_HOSTS = /(^|\.)(x\.com|twitter\.com|instagram\.com|tiktok\.com|linkedin\.com|threads\.net|bsky\.app|mastodon\.|discord\.gg|discord\.com|reddit\.com|twitch\.tv|facebook\.com|t\.me)$/i;
const SPONSOR_HOSTS = /(^|\.)(amzn\.to|amazon\.|patreon\.com|ko-fi\.com|buymeacoffee\.com|gumroad\.com|shopify\.|geni\.us|bit\.ly|tinyurl\.com|linktr\.ee|squarespace\.com|nordvpn\.com|skillshare\.com|brilliant\.org|audible\.com)$/i;
const MEDIA_HOSTS = /(^|\.)(youtube\.com|youtu\.be|spotify\.com|music\.apple\.com|soundcloud\.com|bandcamp\.com|vimeo\.com|podcasts\.apple\.com|open\.spotify\.com)$/i;

export function classifyLinkCategory(host: string): LinkCategory {
  const clean = host.toLowerCase().replace(/^www\./, "");
  if (CODE_HOSTS.test(clean)) return "code";
  if (SOCIAL_HOSTS.test(clean)) return "social";
  if (SPONSOR_HOSTS.test(clean)) return "sponsor";
  if (MEDIA_HOSTS.test(clean)) return "media";
  return "other";
}

export function groupExtractedLinks(links: ExtractedLink[]): Record<LinkCategory, ExtractedLink[]> {
  const grouped: Record<LinkCategory, ExtractedLink[]> = {
    code: [],
    social: [],
    sponsor: [],
    media: [],
    other: [],
  };
  for (const link of links) {
    const cat = link.category ?? classifyLinkCategory(link.host);
    grouped[cat].push({ ...link, category: cat });
  }
  return grouped;
}

export type DescriptionToken =
  | { kind: "text"; value: string }
  | { kind: "timestamp"; raw: string; seconds: number }
  | { kind: "url"; url: string }
  | { kind: "hashtag"; tag: string };

export type StreamDiagnostics = {
  isHdr: boolean;
  isHighFps: boolean;
  maxFps: number | null;
  maxWidth: number | null;
  maxHeight: number | null;
  aspectRatio: string | null;
  isVertical: boolean;
  isUltrawide: boolean;
  codecs: string[];
  estimatedMbPerMin: number | null;
};

export type EngagementSummary = {
  likeRatioPercent: number | null;
  hashtags: string[];
  links: ExtractedLink[];
  publishedLabel: string | null;
  ageLabel: string | null;
};

const URL_RE = /\bhttps?:\/\/[^\s<>()[\]"']+/gi;
const TIMESTAMP_RE = /\b(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\b/g;
const HASHTAG_RE = /(?:^|\s)(#[a-zA-Z0-9_]{2,40})\b/g;

export function parseClockToken(raw: string): number | null {
  const parts = raw.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** Extract unique external links from a video description. */
export function extractDescriptionLinks(description: string | null | undefined): ExtractedLink[] {
  if (!description) return [];
  const seen = new Set<string>();
  const out: ExtractedLink[] = [];
  for (const match of description.matchAll(URL_RE)) {
    const cleaned = match[0].replace(/[.,!?;:)\]]+$/, "");
    if (seen.has(cleaned)) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      seen.add(cleaned);
      const host = parsed.hostname.replace(/^www\./, "");
      const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
      const label = `${host}${pathPart}`.slice(0, 64);
      out.push({ url: parsed.toString(), host, label, category: classifyLinkCategory(host) });
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

/** Extract unique `#hashtags` from description/title text. */
export function extractHashtags(text: string | null | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(HASHTAG_RE)) {
    const tag = match[1];
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** Tokenize a single line of description text into text, clickable timestamps, URLs, and hashtags. */
export function tokenizeDescriptionLine(line: string, durationSec?: number | null): DescriptionToken[] {
  if (!line) return [];
  const matches: Array<{ start: number; end: number; token: DescriptionToken }> = [];

  for (const m of line.matchAll(URL_RE)) {
    if (m.index == null) continue;
    const cleaned = m[0].replace(/[.,!?;:)\]]+$/, "");
    matches.push({ start: m.index, end: m.index + cleaned.length, token: { kind: "url", url: cleaned } });
  }
  for (const m of line.matchAll(TIMESTAMP_RE)) {
    if (m.index == null) continue;
    const sec = parseClockToken(m[0]);
    if (sec == null) continue;
    if (typeof durationSec === "number" && durationSec > 0 && sec > durationSec) continue;
    matches.push({ start: m.index, end: m.index + m[0].length, token: { kind: "timestamp", raw: m[0], seconds: sec } });
  }
  for (const m of line.matchAll(HASHTAG_RE)) {
    if (m.index == null) continue;
    const tag = m[1];
    const tagStart = m.index + m[0].indexOf(tag);
    matches.push({ start: tagStart, end: tagStart + tag.length, token: { kind: "hashtag", tag } });
  }

  matches.sort((a, b) => a.start - b.start || b.end - a.end);

  const tokens: DescriptionToken[] = [];
  let cursor = 0;
  for (const m of matches) {
    if (m.start < cursor) continue;
    if (m.start > cursor) tokens.push({ kind: "text", value: line.slice(cursor, m.start) });
    tokens.push(m.token);
    cursor = m.end;
  }
  if (cursor < line.length) tokens.push({ kind: "text", value: line.slice(cursor) });
  return tokens;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function classifyAspectRatio(width: number | null, height: number | null): {
  label: string | null;
  isVertical: boolean;
  isUltrawide: boolean;
} {
  if (!width || !height || width <= 0 || height <= 0) {
    return { label: null, isVertical: false, isUltrawide: false };
  }
  const ratio = width / height;
  const isVertical = ratio < 0.85;
  const isUltrawide = ratio >= 2.1;
  if (Math.abs(ratio - 16 / 9) < 0.06) return { label: "16:9", isVertical: false, isUltrawide: false };
  if (Math.abs(ratio - 9 / 16) < 0.06) return { label: "9:16", isVertical: true, isUltrawide: false };
  if (Math.abs(ratio - 4 / 3) < 0.06) return { label: "4:3", isVertical: false, isUltrawide: false };
  if (Math.abs(ratio - 1) < 0.05) return { label: "1:1", isVertical: false, isUltrawide: false };
  if (Math.abs(ratio - 21 / 9) < 0.12) return { label: "21:9", isVertical: false, isUltrawide: true };
  const d = gcd(width, height);
  const w = Math.round(width / d);
  const h = Math.round(height / d);
  const label = w <= 32 && h <= 32 ? `${w}:${h}` : `${ratio.toFixed(2)}:1`;
  return { label, isVertical, isUltrawide };
}

/** Inspect available video formats to surface HDR, HFR, aspect ratio, codecs, and bitrate density. */
export function analyzeStreamDiagnostics(
  formats: VideoFormat[],
  selected?: VideoPreset | null,
  durationSec?: number | null,
): StreamDiagnostics {
  const videoFormats = formats.filter((f) => f.hasVideo);
  const isHdr = videoFormats.some((f) => /hdr|vp9\.2|av01\.0\.0[89]|av01\.0\.1|hlg|pq/i.test(`${f.qualityLabel} ${f.mime}`));
  let maxFps: number | null = null;
  let maxWidth: number | null = null;
  let maxHeight: number | null = null;
  const codecSet = new Set<string>();

  for (const f of videoFormats) {
    if (f.fps && (maxFps == null || f.fps > maxFps)) maxFps = f.fps;
    if (f.height && (maxHeight == null || f.height > maxHeight)) {
      maxHeight = f.height;
      maxWidth = f.width ?? null;
    }
    if (f.codec) codecSet.add(f.codec);
  }

  const aspect = classifyAspectRatio(maxWidth, maxHeight);
  let estimatedMbPerMin: number | null = null;
  if (selected?.size && durationSec && durationSec > 0) {
    const minutes = durationSec / 60;
    estimatedMbPerMin = Math.round(((selected.size / (1024 * 1024)) / minutes) * 10) / 10;
  }

  return {
    isHdr,
    isHighFps: (maxFps ?? 0) >= 48,
    maxFps,
    maxWidth,
    maxHeight,
    aspectRatio: aspect.label,
    isVertical: aspect.isVertical,
    isUltrawide: aspect.isUltrawide,
    codecs: [...codecSet],
    estimatedMbPerMin,
  };
}

export function formatRelativeAge(isoDate: string | null | undefined, nowMs = Date.now()): string | null {
  if (!isoDate) return null;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function analyzeEngagement(
  video: Pick<ResolvedVideo, "viewCount" | "likeCount" | "description" | "title" | "publishedAt">,
  nowMs = Date.now(),
): EngagementSummary {
  const likeRatioPercent =
    video.viewCount && video.viewCount > 0 && video.likeCount != null && video.likeCount >= 0
      ? Math.round((video.likeCount / video.viewCount) * 1000) / 10
      : null;
  const hashtags = extractHashtags(`${video.title ?? ""}\n${video.description ?? ""}`);
  const links = extractDescriptionLinks(video.description);
  const publishedLabel = video.publishedAt
    ? (() => {
        const d = new Date(video.publishedAt);
        return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
      })()
    : null;
  return {
    likeRatioPercent,
    hashtags,
    links,
    publishedLabel,
    ageLabel: formatRelativeAge(video.publishedAt, nowMs),
  };
}

/**
 * Estimate download transfer time in human-readable form for a byte size and link speed in Mbps.
 * Uses 85% effective throughput overhead to stay realistic.
 */
export function estimateDownloadEta(bytes: number | null | undefined, bandwidthMbps: number): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mbps = Math.max(0.5, Number.isFinite(bandwidthMbps) ? bandwidthMbps : 50);
  const effectiveBytesPerSec = (mbps * 1_000_000) / 8 * 0.85;
  const seconds = Math.max(1, Math.round(bytes / effectiveBytesPerSec));
  if (seconds < 60) return `~${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins < 60) return rem > 0 ? `~${mins}m ${rem}s` : `~${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `~${hours}h ${remMin}m` : `~${hours}h`;
}

/** Fallback size estimate from bitrate + duration when contentLength isn't advertised. */
export function estimateFormatBytes(format: Pick<VideoFormat, "size" | "bitrate">, durationSec: number | null): number | null {
  if (format.size && format.size > 0) return format.size;
  if (format.bitrate && format.bitrate > 0 && durationSec && durationSec > 0) {
    return Math.round((format.bitrate / 8) * durationSec);
  }
  return null;
}

export type PresetStorageRow = {
  id: string;
  label: string;
  codec: string;
  ext: string;
  bytes: number | null;
  mbPerMin: number | null;
  gbPerHour: number | null;
  savingsPercentVsLargest: number | null;
};

/** Compute storage budget metrics (MB/min, GB/hr, savings %) across presets. */
export function buildPresetStorageMatrix(
  presets: VideoPreset[],
  durationSec: number | null | undefined,
): PresetStorageRow[] {
  const maxBytes = presets.reduce((max, p) => (p.size && p.size > max ? p.size : max), 0);
  const mins = durationSec && durationSec > 0 ? durationSec / 60 : null;
  return presets.map((p) => {
    const bytes = p.size && p.size > 0 ? p.size : null;
    const mbPerMin = bytes && mins ? Math.round(((bytes / (1024 * 1024)) / mins) * 10) / 10 : null;
    const gbPerHour = mbPerMin != null ? Math.round(((mbPerMin * 60) / 1024) * 100) / 100 : null;
    const savingsPercentVsLargest =
      bytes && maxBytes > 0 ? Math.max(0, Math.round((1 - bytes / maxBytes) * 100)) : null;
    return {
      id: p.id,
      label: p.title,
      codec: p.codec ?? p.ext.toUpperCase(),
      ext: p.ext,
      bytes,
      mbPerMin,
      gbPerHour,
      savingsPercentVsLargest,
    };
  });
}

function formatAudioRole(f: Pick<VideoFormat, "isOriginal" | "isDubbed" | "isAutoDubbed" | "isDescriptive">): string | null {
  if (f.isDescriptive) return "descriptive";
  if (f.isAutoDubbed) return "auto-dubbed";
  if (f.isDubbed) return "dubbed";
  if (f.isOriginal) return "original";
  return null;
}

/** Generate a MediaInfo-style technical stream dossier in plain text or JSON. */
export function buildMediaInfoReport(video: ResolvedVideo, format: "text" | "json" = "text"): string {
  const diag = analyzeStreamDiagnostics(video.formats, video.presets[0] ?? null, video.duration);
  if (format === "json") {
    return JSON.stringify(
      {
        general: {
          id: video.id,
          title: video.title,
          author: video.author,
          url: video.url,
          durationSec: video.duration,
          publishedAt: video.publishedAt ?? null,
          diagnostics: diag,
        },
        presets: buildPresetStorageMatrix(video.presets, video.duration),
        streams: video.formats.map((f) => ({
          itag: f.itag,
          formatId: f.formatId ?? String(f.itag),
          kind: f.hasVideo && f.hasAudio ? "muxed" : f.hasVideo ? "video" : "audio",
          quality: f.qualityLabel,
          width: f.width ?? null,
          height: f.height ?? null,
          fps: f.fps ?? null,
          codec: f.codec,
          ext: f.ext,
          bitrateBps: f.bitrate ?? null,
          sizeBytes: f.size ?? null,
          language: f.language ?? null,
          audioRole: formatAudioRole(f),
        })),
      },
      null,
      2,
    );
  }

  const lines = [
    "General",
    `Complete name                            : ${video.title}`,
    `Video ID                                 : ${video.id}`,
    `Channel                                  : ${video.author}`,
    `URL                                      : ${video.url}`,
    `Duration                                 : ${video.duration ?? 0} s`,
    `Aspect / Max Resolution                  : ${diag.aspectRatio ?? "unknown"} (${diag.maxWidth ?? "?"}x${diag.maxHeight ?? "?"} @ ${diag.maxFps ?? "?"}fps${diag.isHdr ? " HDR" : ""})`,
    `Available Codecs                         : ${diag.codecs.join(", ") || "unknown"}`,
    "",
    `Streams (${video.formats.length})`,
    ...video.formats.map((f) => {
      const kind = f.hasVideo && f.hasAudio ? "AV " : f.hasVideo ? "VID" : "AUD";
      const kbps = f.bitrate ? `${Math.round(f.bitrate / 1000)} kbps` : "—";
      const mb = f.size ? `${(f.size / (1024 * 1024)).toFixed(1)} MB` : "—";
      const role = formatAudioRole(f);
      const lang = f.language ? ` [${f.language}${role ? `/${role}` : ""}]` : "";
      return `  [${kind}] id=${(f.formatId ?? String(f.itag)).padEnd(7)} ${(f.qualityLabel || "—").padEnd(10)} ${(f.codec || f.ext).padEnd(8)} ${kbps.padEnd(11)} ${mb}${lang}`;
    }),
  ];
  return lines.join("\n");
}

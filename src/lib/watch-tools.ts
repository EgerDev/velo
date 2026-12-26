import { feedUrlForChannelId, type FeedVideo } from "./watch-feed.ts";
import type { WatchedChannel } from "./watch-store.ts";
import { CHANNEL_ID_RE } from "./youtube-channel.ts";

export type TimelineEntry = FeedVideo & {
  channelId: string;
  channelTitle: string;
  channelTags: string[];
  isNew: boolean;
  matchedAlerts: string[];
};

/** Merge all watched channel feeds into a single reverse-chronological timeline. */
export function buildUnifiedTimeline(
  channels: WatchedChannel[],
  feedsByChannel: Record<string, FeedVideo[]>,
  opts: {
    tag?: string | null;
    viewMode?: "channels" | "timeline";
    onlyNew?: boolean;
    query?: string;
    hideShorts?: boolean;
    keywordAlerts?: string[];
    dismissedVideoIds?: Set<string>;
    includeMuted?: boolean;
  } = {},
): TimelineEntry[] {
  const tag = opts.tag?.trim().toLowerCase() || null;
  // Search and Shorts controls disappear when the user switches to cards.
  const timeline = opts.viewMode !== "channels";
  const query = timeline ? (opts.query ?? "").trim().toLowerCase() : "";
  const alerts = (opts.keywordAlerts ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
  const dismissed = opts.dismissedVideoIds ?? null;
  const entries: TimelineEntry[] = [];

  for (const ch of channels) {
    if (ch.muted && !opts.includeMuted) continue;
    const chTags = ch.tags ?? [];
    if (tag && !chTags.some((t) => t.toLowerCase() === tag)) continue;
    const videos = feedsByChannel[ch.channelId] ?? [];
    for (const v of videos) {
      if (dismissed?.has(v.id)) continue;
      if (timeline && opts.hideShorts && /#shorts\b/i.test(v.title)) continue;
      const isNew = v.publishedMs > ch.lastSeenMs;
      if (timeline && opts.onlyNew && !isNew) continue;
      if (
        query &&
        !v.title.toLowerCase().includes(query) &&
        !ch.title.toLowerCase().includes(query)
      ) {
        continue;
      }
      const lowerTitle = v.title.toLowerCase();
      const matchedAlerts = alerts.filter((kw) => lowerTitle.includes(kw));
      entries.push({
        ...v,
        channelId: ch.channelId,
        channelTitle: ch.title,
        channelTags: chTags,
        isNew,
        matchedAlerts,
      });
    }
  }

  entries.sort((a, b) => b.publishedMs - a.publishedMs);
  return entries;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Export watched channels (all or scoped to a single tag) as a standard OPML 2.0 file. */
export function exportWatchOpml(channels: WatchedChannel[], opts?: { tag?: string | null }): string {
  const tagFilter = opts?.tag?.trim().toLowerCase() || null;
  const scoped = tagFilter
    ? channels.filter((c) => (c.tags ?? []).some((t) => t.toLowerCase() === tagFilter))
    : channels;
  const heading = tagFilter ? `Velo YouTube Subscriptions (#${opts?.tag?.trim()})` : "Velo YouTube Subscriptions";
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${escapeXmlAttr(heading)}</title>`,
    "  </head>",
    "  <body>",
    `    <outline text="${escapeXmlAttr(heading)}" title="${escapeXmlAttr(heading)}">`,
  ];
  for (const ch of scoped) {
    if (!CHANNEL_ID_RE.test(ch.channelId)) continue;
    const xmlUrl = feedUrlForChannelId(ch.channelId);
    const htmlUrl = `https://www.youtube.com/channel/${ch.channelId}`;
    const title = escapeXmlAttr(ch.title || ch.channelId);
    const category = ch.tags?.length ? ` category="${escapeXmlAttr(ch.tags.join(","))}"` : "";
    lines.push(
      `      <outline type="rss" text="${title}" title="${title}" xmlUrl="${escapeXmlAttr(xmlUrl)}" htmlUrl="${escapeXmlAttr(htmlUrl)}"${category} />`,
    );
  }
  lines.push("    </outline>", "  </body>", "</opml>", "");
  return lines.join("\n");
}

export type ImportedChannel = {
  channelId: string;
  title: string;
  tags?: string[];
};

const MAX_CHANNEL_TAGS = 6;

function readAttr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`, "i"));
  return m ? unescapeXml(m[1]).trim() : null;
}

/** Parse standard OPML XML (NewPipe, FreeTube, Feedly, YouTube OPML) into channel descriptors. */
export function parseWatchOpml(xml: string): ImportedChannel[] {
  const out = new Map<string, ImportedChannel>();
  for (const match of xml.matchAll(/<outline\b([^>]*)>/gi)) {
    const attrs = match[1];
    const xmlUrl = readAttr(attrs, "xmlUrl") ?? "";
    const htmlUrl = readAttr(attrs, "htmlUrl") ?? "";
    const idMatch =
      xmlUrl.match(/channel_id=(UC[A-Za-z0-9_-]{22})/i) ??
      htmlUrl.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/i);
    if (!idMatch) continue;
    const channelId = idMatch[1];
    if (!CHANNEL_ID_RE.test(channelId) || out.has(channelId)) continue;
    const title = readAttr(attrs, "title") || readAttr(attrs, "text") || channelId;
    const categoryRaw = readAttr(attrs, "category");
    const tags = categoryRaw
      ? categoryRaw
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, MAX_CHANNEL_TAGS)
      : undefined;
    out.set(channelId, { channelId, title, ...(tags?.length ? { tags } : {}) });
  }
  return [...out.values()];
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/** Parse Google Takeout `subscriptions.csv` (`Channel Id,Channel Url,Channel Title`). */
export function parseTakeoutSubscriptionsCsv(csv: string): ImportedChannel[] {
  const out = new Map<string, ImportedChannel>();
  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    const idCandidate =
      cols.find((c) => CHANNEL_ID_RE.test(c)) ??
      cols
        .map((c) => c.match(/\/channel\/(UC[A-Za-z0-9_-]{22})/)?.[1] ?? null)
        .find((c): c is string => Boolean(c));
    if (!idCandidate || out.has(idCandidate)) continue;
    const title = cols[2]?.trim() || cols.find((c) => c && !c.startsWith("http") && c !== idCandidate) || idCandidate;
    out.set(idCandidate, { channelId: idCandidate, title });
  }
  return [...out.values()];
}

export function normalizeChannelTags(raw: string): string[] {
  const unique = new Set<string>();
  for (const part of raw.split(/[,\s]+/)) {
    const clean = part.replace(/^#/, "").trim().slice(0, 24);
    if (clean) unique.add(clean);
    if (unique.size >= MAX_CHANNEL_TAGS) break;
  }
  return [...unique];
}

export type ChannelCadence = {
  uploadsPerWeek: number;
  avgDaysBetween: number;
  label: string;
};

/** Estimate a channel's upload cadence from its RSS feed timestamps. */
export function computeChannelCadence(videos: FeedVideo[]): ChannelCadence | null {
  const times = videos
    .map((v) => v.publishedMs)
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => b - a);
  if (times.length < 2) return null;
  const spanDays = Math.max(1, (times[0] - times[times.length - 1]) / 86_400_000);
  const intervals = times.length - 1;
  const avgDaysBetween = Math.round((spanDays / intervals) * 10) / 10;
  const uploadsPerWeek = Math.round((intervals / (spanDays / 7)) * 10) / 10;
  const label =
    uploadsPerWeek >= 7
      ? `${uploadsPerWeek.toFixed(0)}/wk · daily`
      : uploadsPerWeek >= 1
        ? `${uploadsPerWeek.toFixed(1)}/wk`
        : `every ${Math.round(avgDaysBetween)}d`;
  return { uploadsPerWeek, avgDaysBetween, label };
}

/**
 * Parse NewPipe JSON export (`{ subscriptions: [{ url, name }] }`),
 * FreeTube JSON/NDJSON profiles (`{ subscriptions: [{ id, name }] }`), or plain JSON arrays.
 */
export function parseNewPipeOrFreeTubeSubscriptions(raw: string): ImportedChannel[] {
  const out = new Map<string, ImportedChannel>();
  const addItem = (idLike: string | undefined, nameLike: string | undefined) => {
    if (!idLike) return;
    const match = idLike.match(/(UC[A-Za-z0-9_-]{22})/);
    const channelId = match?.[1];
    if (!channelId || !CHANNEL_ID_RE.test(channelId) || out.has(channelId)) return;
    out.set(channelId, { channelId, title: (nameLike || channelId).trim() });
  };

  const inspectRecord = (obj: unknown) => {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
      for (const item of obj) inspectRecord(item);
      return;
    }
    const rec = obj as Record<string, unknown>;
    if (Array.isArray(rec.subscriptions)) {
      for (const sub of rec.subscriptions) inspectRecord(sub);
    }
    const urlOrId =
      (typeof rec.channelId === "string" && rec.channelId) ||
      (typeof rec.id === "string" && rec.id) ||
      (typeof rec.url === "string" && rec.url) ||
      undefined;
    const name =
      (typeof rec.name === "string" && rec.name) ||
      (typeof rec.title === "string" && rec.title) ||
      undefined;
    addItem(urlOrId, name);
  };

  try {
    inspectRecord(JSON.parse(raw));
  } catch {
    // FreeTube profiles.db is newline-delimited JSON (NDJSON)
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        inspectRecord(JSON.parse(trimmed));
      } catch {
        // ignore malformed line
      }
    }
  }
  return [...out.values()];
}

/** Export unified watch timeline as a clean Markdown digest. */
export function exportTimelineMarkdown(entries: TimelineEntry[]): string {
  const lines = [
    `# Velo Channel Watch Digest (${new Date().toISOString().slice(0, 10)})`,
    "",
  ];
  for (const v of entries) {
    const date = new Date(v.publishedMs).toISOString().slice(0, 10);
    const badge = v.isNew ? " **[NEW]**" : "";
    lines.push(`- ${date} · **${v.channelTitle}** — [${v.title}](https://www.youtube.com/watch?v=${v.id})${badge}`);
  }
  return lines.join("\n") + "\n";
}

/** Export unified watch timeline as a standard JSON Feed 1.1 document. */
export function exportTimelineJsonFeed(entries: TimelineEntry[]): string {
  return JSON.stringify(
    {
      version: "https://jsonfeed.org/version/1.1",
      title: "Velo Channel Watch Timeline",
      items: entries.map((v) => ({
        id: v.id,
        url: `https://www.youtube.com/watch?v=${v.id}`,
        title: v.title,
        content_text: v.description.trim() || v.title,
        date_published: v.publishedAt || new Date(v.publishedMs).toISOString(),
        authors: [{ name: v.channelTitle }],
        image: v.thumbnail,
        tags: v.channelTags,
      })),
    },
    null,
    2,
  );
}

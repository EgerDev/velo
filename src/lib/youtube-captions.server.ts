import { fetchDirectIpv4 } from "@/lib/ipv4-bind.server";
import type { CaptionTrack, TranslationLanguage } from "@/lib/youtube";
import { YOUTUBE_TRANSLATE_LANGUAGES } from "@/lib/youtube";
import { fileBasename } from "@/lib/safe-filename";
import { parseTimeToSeconds, parseWebVttIntoCues, type TranscriptCue } from "@/lib/transcript";
import { getClient, getPlayableInfo, type PlayableInfo } from "@/lib/youtube-client.server";
import type { MetadataSessionOptions } from "@/lib/ytdlp-auth";
import { sharedMetadataCacheKey } from "@/lib/metadata-cache-policy";

function contentDisposition(title: string, ext: string): string {
  const base = fileBasename(title);
  const ascii = `${base.replace(/[^\x20-\x7E]/g, "_")}.${ext}`;
  const encoded = encodeURIComponent(`${base}.${ext}`).replace(/'/g, "%27");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// VTT cache — avoids re-fetching the same caption track from YouTube's
// timedtext endpoint, which is the primary cause of 429 rate-limiting.
// Key: "videoId:vssId" or "videoId:vssId:tlang" for translations.
// ---------------------------------------------------------------------------
const VTT_TTL_MS = 15 * 60_000;
const MAX_VTT_CACHE = 100;
const vttCache = new Map<string, { vtt: string; expires: number }>();

function vttCacheKey(
  videoId: string,
  vssId: string,
  tlang: string | undefined,
  session: MetadataSessionOptions | undefined,
): string | null {
  const parts = tlang ? ["captions", videoId, vssId, tlang] : ["captions", videoId, vssId];
  return sharedMetadataCacheKey(parts, session);
}

function evictVttCache() {
  if (vttCache.size <= MAX_VTT_CACHE) return;
  const now = Date.now();
  for (const [key, entry] of vttCache) {
    if (entry.expires <= now) vttCache.delete(key);
  }
  if (vttCache.size > MAX_VTT_CACHE) {
    const sorted = [...vttCache.entries()].sort((a, b) => a[1].expires - b[1].expires);
    const toRemove = sorted.slice(0, vttCache.size - MAX_VTT_CACHE);
    for (const [key] of toRemove) vttCache.delete(key);
  }
}

export function collectCaptions(info: PlayableInfo): CaptionTrack[] {
  const tracks = info.captions?.caption_tracks ?? [];
  const out: CaptionTrack[] = [];
  const seen = new Set<string>();
  for (const track of tracks) {
    const languageCode = track.language_code?.trim();
    const vssId = track.vss_id?.trim();
    if (!languageCode || !vssId) continue;
    const key = `${languageCode}:${vssId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const languageName = track.name?.text?.trim() || languageCode;
    out.push({
      languageCode,
      languageName,
      kind: track.kind === "asr" ? "asr" : "manual",
      vssId,
      translatable: track.is_translatable === true,
    });
  }
  return out;
}

export function collectTranslationLanguages(info: PlayableInfo): TranslationLanguage[] {
  const out: TranslationLanguage[] = [];
  const seen = new Set<string>();
  for (const lang of info.captions?.translation_languages ?? []) {
    const code = lang.language_code?.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name: lang.language_name?.text?.trim() || code });
  }
  if (!out.length) return [...YOUTUBE_TRANSLATE_LANGUAGES];
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function streamYoutubeCaptions(
  id: string,
  languageCode: string,
  vssId: string,
  session?: MetadataSessionOptions,
): Promise<Response> {
  const yt = await getClient(session);
  const info = await getPlayableInfo(yt, id, session);
  const track = info.captions?.caption_tracks?.find(
    (item) => item.language_code === languageCode && item.vss_id === vssId,
  );
  if (!track?.base_url) {
    throw new Error("That caption track isn't available.");
  }
  const title = fileBasename(info.basic_info.title?.trim() || "captions");
  const lang = languageCode.replace(/[^\w-]/g, "") || "captions";
  const responseHeaders: Record<string, string> = {
    "Content-Type": "text/vtt; charset=utf-8",
    "Content-Disposition": contentDisposition(`${title}.${lang}`, "vtt"),
    "Cache-Control": "no-store",
  };

  const { vtt } = await loadCaptionTrack(id, track, undefined, session);
  return new Response(vtt, { status: 200, headers: responseHeaders });
}

// The editor parser is intentionally permissive for imported files and folds
// rolling captions together. Inspect every upstream timing before that pass.
function validCueTimings(vtt: string): boolean {
  const timing = /^((?:\d{2,6}:)?[0-5]\d:[0-5]\d\.\d{3})[ \t]+-->[ \t]+((?:\d{2,6}:)?[0-5]\d:[0-5]\d\.\d{3})(?:[ \t]+.*)?$/;
  const [header, ...blocks] = vtt.replace(/\r\n?/g, "\n").trimEnd().split(/\n{2,}/);
  if (header.includes("-->") || !header.split("\n").slice(1).every(
    (line) => /^(?:Kind:|Language:|X-TIMESTAMP-MAP=)/.test(line),
  )) return false;
  let previousStart = -1;
  for (const block of blocks) {
    if (/^(?:NOTE(?:[ \t\n]|$)|(?:STYLE|REGION)(?:\n|$))/.test(block)) {
      if (block.includes("-->")) return false;
      continue;
    }
    // A cue has an optional identifier and exactly one timing line. Checking
    // only lines that already contain an arrow misses malformed delimiters.
    const [first, second] = block.split("\n", 2);
    const line = first.includes("-->") ? first : second;
    const match = line && timing.exec(line);
    if (!match || block.lastIndexOf("-->") !== block.indexOf("-->")) return false;
    const start = parseTimeToSeconds(match[1]);
    const end = parseTimeToSeconds(match[2]);
    if (start < previousStart || end <= start) return false;
    previousStart = start;
  }
  return true;
}

async function loadCaptionTrack(
  id: string,
  track: { base_url: string; language_code: string; vss_id: string },
  tlang: string | undefined,
  session: MetadataSessionOptions | undefined,
): Promise<{ vtt: string; cues?: TranscriptCue[] }> {
  const cacheKey = vttCacheKey(id, track.vss_id, tlang, session);
  const cached = cacheKey ? vttCache.get(cacheKey) : undefined;
  if (cached && cached.expires > Date.now()) return { vtt: cached.vtt };

  const target = new URL(track.base_url);
  target.searchParams.set("fmt", "vtt");
  if (tlang) target.searchParams.set("tlang", tlang);
  let vtt: string | null = null;
  const upstream = await fetchDirectIpv4(target.toString(), {
    headers: {
      accept: "text/vtt, text/plain, */*",
      referer: "https://www.youtube.com/",
      ...(session ? { cookie: session.cookie } : {}),
    },
    signal: AbortSignal.timeout(12_000),
  });

  if (upstream.ok) {
    vtt = await upstream.text();
  } else if (upstream.status === 429 || upstream.status === 502) {
    // timedtext is throttling this server's IP — route through yt-dlp over
    // SOCKS so the request comes from a different IP entirely.
    try {
      const { fetchSubtitlesViaYtdlp } = await import("@/lib/ytdlp.server");
      vtt = await fetchSubtitlesViaYtdlp({
        id,
        lang: track.language_code,
        tlang,
      });
    } catch {
      /* yt-dlp best-effort; fall through to the error below */
    }
    if (!vtt) {
      throw new Error("YouTube is rate-limiting caption fetches from this server right now. Try again in a minute.");
    }
  } else {
    throw new Error(`YouTube timedtext responded with status ${upstream.status}`);
  }

  if (!/^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/.test(vtt) || !validCueTimings(vtt)) {
    throw new Error("YouTube returned invalid WebVTT captions. Please retry.");
  }
  const cues = parseWebVttIntoCues(vtt);
  if (!cues.length && vtt.includes("-->")) {
    throw new Error("Could not read the WebVTT captions. Please retry.");
  }
  if (cacheKey) {
    vttCache.set(cacheKey, { vtt, expires: Date.now() + VTT_TTL_MS });
    evictVttCache();
  }
  return { vtt, cues };
}

export async function getTranscriptText(
  id: string,
  languageCode?: string,
  vssId?: string,
  tlang?: string,
  session?: MetadataSessionOptions,
): Promise<{
  videoId: string;
  languageCode: string;
  languageName: string;
  kind: "manual" | "asr";
  vssId: string;
  /** Set when the cues were machine-translated by YouTube (`tlang=`). */
  translatedTo: TranslationLanguage | null;
  vtt: string;
  cues: TranscriptCue[];
  totalWords: number;
  readingMinutes: number;
}> {
  const yt = await getClient(session);
  const info = await getPlayableInfo(yt, id, session);
  const tracks = info.captions?.caption_tracks ?? [];
  if (!tracks.length) {
    throw new Error("No captions or transcripts are available for this video.");
  }

  // Every explicit constraint must match. Otherwise the UI and exported
  // filename can advertise the requested language while serving another.
  const track = languageCode !== undefined || vssId !== undefined
    ? tracks.find((item) =>
        (languageCode === undefined || item.language_code === languageCode) &&
        (vssId === undefined || item.vss_id === vssId))
    : tracks.find((item) => item.kind !== "asr") ?? tracks[0];

  if (!track?.base_url) {
    throw new Error("Could not find a valid caption track URL.");
  }

  // YouTube's own machine translation — the same free "Auto-translate" the
  // player offers. Only translatable tracks accept it; ignore it otherwise
  // rather than fail the whole transcript.
  const translatedTo =
    tlang && track.is_translatable
      ? (collectTranslationLanguages(info).find((lang) => lang.code === tlang) ?? { code: tlang, name: tlang })
      : null;

  const { vtt, cues = parseWebVttIntoCues(vtt) } = await loadCaptionTrack(id, track, translatedTo?.code, session);
  const totalWords = cues.reduce((acc, cue) => acc + cue.text.split(/\s+/).filter(Boolean).length, 0);
  const readingMinutes = Math.max(1, Math.round(totalWords / 200));

  return {
    videoId: id,
    languageCode: track.language_code,
    languageName: track.name?.text || track.language_code,
    kind: track.kind === "asr" ? "asr" : "manual",
    vssId: track.vss_id,
    translatedTo,
    vtt,
    cues,
    totalWords,
    readingMinutes,
  };
}

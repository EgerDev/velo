import { strToU8, zipSync } from "fflate";
import type { Chapter } from "./chapters.ts";
import { extractHashtags } from "./media-intelligence.ts";
import { escapeVttText, formatVttTime } from "./transcript.ts";
import type { ResolvedVideo } from "./youtube-types.ts";

export type Sidecar = {
  content: string;
  filename: string;
  mimeType: string;
};

function safeStem(title: string): string {
  return (
    title
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 80) || "video"
  );
}

/** `<stem>.description.txt` — the plain description, editors read it as show notes. */
export function descriptionSidecar(title: string, description: string | null | undefined): Sidecar | null {
  const body = (description ?? "").trim();
  if (!body) return null;
  return {
    content: `${title}\n\n${body}\n`,
    filename: `${safeStem(title)}.description.txt`,
    mimeType: "text/plain;charset=utf-8",
  };
}

/**
 * `<stem>.chapters.vtt` — a WebVTT cue per chapter. NLEs and players (VLC,
 * mpv, Premiere) read a sibling .vtt as named chapter markers.
 */
export function chaptersVttSidecar(title: string, chapters: Chapter[]): Sidecar | null {
  if (!chapters.length) return null;
  const lines = ["WEBVTT", ""];
  for (const chapter of chapters) {
    // Total-ms arithmetic: rounding the fraction on its own can yield a
    // 4-digit ms field (12.9996 -> "12.1000") that players reject.
    lines.push(`${formatVttTime(chapter.start)} --> ${formatVttTime(chapter.end)}`);
    lines.push(escapeVttText(chapter.title));
    lines.push("");
  }
  return {
    content: lines.join("\n"),
    filename: `${safeStem(title)}.chapters.vtt`,
    mimeType: "text/vtt;charset=utf-8",
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeYamlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
}

function uploadDateCompact(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function uploadDateIso(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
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

/** `<stem>.info.json` — yt-dlp-compatible archival metadata sidecar. */
export function infoJsonSidecar(video: ResolvedVideo, chapters: Chapter[] = []): Sidecar {
  const payload = {
    id: video.id,
    title: video.title,
    fulltitle: video.title,
    webpage_url: video.url,
    original_url: video.url,
    extractor: "youtube",
    extractor_key: "Youtube",
    uploader: video.author,
    channel: video.author,
    channel_url: video.authorUrl ?? null,
    duration: video.duration,
    view_count: video.viewCount,
    like_count: video.likeCount,
    upload_date: uploadDateCompact(video.publishedAt),
    release_date: uploadDateCompact(video.publishedAt),
    thumbnail: video.thumbnail,
    description: video.description ?? "",
    is_live: Boolean(video.isLive),
    tags: extractHashtags(video.description).map((h) => h.replace(/^#/, "")),
    chapters: chapters.map((c) => ({
      start_time: c.start,
      end_time: c.end,
      title: c.title,
    })),
    formats: video.formats.map((f) => ({
      format_id: f.formatId ?? String(f.itag),
      ext: f.ext,
      width: f.width,
      height: f.height,
      fps: f.fps,
      tbr: f.bitrate ? Math.round(f.bitrate / 1000) : null,
      filesize: f.size,
      vcodec: f.hasVideo ? f.codec : "none",
      acodec: f.hasAudio ? f.codec : "none",
    })),
    _generator: "Velo",
  };
  return {
    content: JSON.stringify(payload, null, 2),
    filename: `${safeStem(video.title)}.info.json`,
    mimeType: "application/json;charset=utf-8",
  };
}

/** `<stem>.nfo` — Kodi / Jellyfin / Plex compatible XML metadata sidecar. */
export function mediaServerNfoSidecar(video: ResolvedVideo): Sidecar {
  const isoDate = uploadDateIso(video.publishedAt);
  const year = isoDate ? isoDate.slice(0, 4) : "";
  const runtimeMin = video.duration ? Math.max(1, Math.round(video.duration / 60)) : "";
  const tags = extractHashtags(video.description).map((h) => h.replace(/^#/, ""));

  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    "<episodedetails>",
    `  <title>${escapeXml(video.title)}</title>`,
    `  <showtitle>${escapeXml(video.author)}</showtitle>`,
    `  <studio>${escapeXml(video.author)}</studio>`,
    `  <plot>${escapeXml(video.description ?? "")}</plot>`,
    ...(isoDate ? [`  <aired>${isoDate}</aired>`, `  <premiered>${isoDate}</premiered>`] : []),
    ...(year ? [`  <year>${year}</year>`] : []),
    ...(runtimeMin ? [`  <runtime>${runtimeMin}</runtime>`] : []),
    `  <uniqueid type="youtube" default="true">${escapeXml(video.id)}</uniqueid>`,
    `  <thumb>${escapeXml(video.thumbnail)}</thumb>`,
    ...tags.map((tag) => `  <tag>${escapeXml(tag)}</tag>`),
    "</episodedetails>",
  ];
  return {
    content: lines.join("\n"),
    filename: `${safeStem(video.title)}.nfo`,
    mimeType: "application/xml;charset=utf-8",
  };
}

/** `<stem>.md` — Obsidian / Notion-ready Markdown note with YAML frontmatter, chapters, and description. */
export function obsidianNoteSidecar(video: ResolvedVideo, chapters: Chapter[] = []): Sidecar {
  const isoDate = uploadDateIso(video.publishedAt);
  const tags = extractHashtags(video.description).map((h) => h.replace(/^#/, ""));
  const lines = [
    "---",
    `title: ${escapeYamlString(video.title)}`,
    `channel: ${escapeYamlString(video.author)}`,
    `video_id: ${escapeYamlString(video.id)}`,
    `url: ${escapeYamlString(video.url)}`,
    ...(isoDate ? [`published: ${isoDate}`] : []),
    ...(video.duration ? [`duration_sec: ${video.duration}`] : []),
    ...(tags.length ? [`tags: [${tags.map(escapeYamlString).join(", ")}]`] : []),
    "---",
    "",
    `# ${video.title}`,
    "",
    `- **Channel:** ${video.author}`,
    `- **Source:** ${video.url}`,
    ...(isoDate ? [`- **Published:** ${isoDate}`] : []),
    "",
  ];

  if (chapters.length > 0) {
    lines.push("## Chapters", "");
    for (const ch of chapters) {
      lines.push(`- [${formatClockBrief(ch.start)}](https://youtu.be/${video.id}?t=${Math.floor(ch.start)}) ${ch.title}`);
    }
    lines.push("");
  }

  if (video.description) {
    lines.push("## Description", "", video.description, "");
  }

  return {
    content: lines.join("\n"),
    filename: `${safeStem(video.title)}.md`,
    mimeType: "text/markdown;charset=utf-8",
  };
}

/** `<stem>.logseq.md` — Logseq / Roam indented outliner Markdown with page properties. */
export function logseqNoteSidecar(video: ResolvedVideo, chapters: Chapter[] = []): Sidecar {
  const isoDate = uploadDateIso(video.publishedAt);
  const tags = extractHashtags(video.description).map((h) => h.replace(/^#/, ""));
  const lines = [
    `title:: ${video.title.replace(/\r?\n/g, " ")}`,
    `channel:: [[${video.author.replace(/[\r\n[\]]+/g, " ")}]]`,
    `url:: ${video.url}`,
    `video-id:: ${video.id}`,
    ...(isoDate ? [`published:: [[${isoDate}]]`] : []),
    ...(tags.length ? [`tags:: ${tags.map((t) => `#${t}`).join(", ")}`] : []),
    "",
    `- ## Summary`,
    `  - `,
  ];
  if (chapters.length > 0) {
    lines.push(`- ## Chapters`);
    for (const ch of chapters) {
      lines.push(`  - [${formatClockBrief(ch.start)}](https://youtu.be/${video.id}?t=${Math.floor(ch.start)}) ${ch.title}`);
    }
  }
  if (video.description) {
    lines.push(`- ## Description`);
    for (const rawLine of video.description.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (trimmed) lines.push(`  - ${trimmed}`);
    }
  }
  return {
    content: `${lines.join("\n")}\n`,
    filename: `${safeStem(video.title)}.logseq.md`,
    mimeType: "text/markdown;charset=utf-8",
  };
}

function escapeCueString(value: string): string {
  return value.replace(/"/g, "'").replace(/\r?\n/g, " ").trim();
}

function formatCueTime(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalFrames = Math.round(clamped * 75);
  const minutes = Math.floor(totalFrames / (60 * 75));
  const seconds = Math.floor((totalFrames % (60 * 75)) / 75);
  const frames = totalFrames % 75;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}

/** `<stem>.cue` — standard CUE sheet for FLAC/MP3/WAV chapter splitting in VLC, foobar2000, and Audacity. */
export function audioCueSheetSidecar(
  video: Pick<ResolvedVideo, "id" | "title" | "author" | "publishedAt">,
  chapters: Chapter[],
  audioFilename?: string,
): Sidecar | null {
  if (!chapters.length) return null;
  const stem = safeStem(video.title);
  const targetFile = audioFilename ?? `${stem}.m4a`;
  const year = uploadDateIso(video.publishedAt)?.slice(0, 4);
  const lines = [
    `REM COMMENT "Generated by Velo from YouTube ${video.id}"`,
    ...(year ? [`REM DATE ${year}`] : []),
    `PERFORMER "${escapeCueString(video.author)}"`,
    `TITLE "${escapeCueString(video.title)}"`,
    `FILE "${escapeCueString(targetFile)}" WAVE`,
  ];
  chapters.forEach((ch, idx) => {
    const trackNo = String(idx + 1).padStart(2, "0");
    lines.push(`  TRACK ${trackNo} AUDIO`);
    lines.push(`    TITLE "${escapeCueString(ch.title)}"`);
    lines.push(`    PERFORMER "${escapeCueString(video.author)}"`);
    lines.push(`    INDEX 01 ${formatCueTime(ch.start)}`);
  });
  return {
    content: `${lines.join("\n")}\n`,
    filename: `${stem}.cue`,
    mimeType: "text/plain;charset=utf-8",
  };
}

export type YtdlpConfInput = {
  preferredCodec?: "auto" | "h264" | "vp9" | "av1";
  defaultQuality?: "best" | "2160" | "1440" | "1080" | "720" | "480" | "audio";
  embedMetadata?: boolean;
  embedChapters?: boolean;
  embedThumbnail?: boolean;
  removeSponsorblock?: boolean;
  outputTemplate?: string;
};

/** Generate a portable `yt-dlp.conf` file matching the user's Velo preferences. */
export function ytdlpConfSidecar(opts: YtdlpConfInput = {}): Sidecar {
  const lines = [
    "# Generated by Velo — place at ~/.config/yt-dlp/config or pass with --config-location",
    "--no-mtime",
    "--download-archive velo-download-archive.txt",
  ];
  if (opts.defaultQuality === "audio") {
    lines.push("-x");
    lines.push("--audio-format m4a");
  } else {
    const maxH = opts.defaultQuality && opts.defaultQuality !== "best" ? Number(opts.defaultQuality) : null;
    const heightFilter = maxH ? `[height<=${maxH}]` : "";
    const codecFilter =
      opts.preferredCodec === "h264"
        ? "[vcodec^=avc1]"
        : opts.preferredCodec === "vp9"
          ? "[vcodec^=vp9]"
          : opts.preferredCodec === "av1"
            ? "[vcodec^=av01]"
            : "";
    lines.push(`-f "bv*${heightFilter}${codecFilter}+ba/b${heightFilter}"`);
    lines.push("--merge-output-format mp4");
  }
  if (opts.embedMetadata) lines.push("--embed-metadata");
  if (opts.embedChapters) lines.push("--embed-chapters");
  if (opts.embedThumbnail) lines.push("--embed-thumbnail");
  if (opts.removeSponsorblock) lines.push("--sponsorblock-remove default");
  const tmpl = (opts.outputTemplate ?? "%(uploader)s - %(title)s [%(id)s].%(ext)s").trim();
  lines.push(`-o "${tmpl.replace(/"/g, '\\"')}"`);
  return {
    content: `${lines.join("\n")}\n`,
    filename: "yt-dlp.conf",
    mimeType: "text/plain;charset=utf-8",
  };
}

/** Package every available metadata sidecar for a video into one clean ZIP archive. */
export function buildArchivalBundleZip(
  video: ResolvedVideo,
  chapters: Chapter[] = [],
  conf?: YtdlpConfInput,
): { bytes: Uint8Array; filename: string; fileCount: number } {
  const sidecars: Sidecar[] = [
    infoJsonSidecar(video, chapters),
    mediaServerNfoSidecar(video),
    obsidianNoteSidecar(video, chapters),
    logseqNoteSidecar(video, chapters),
    ytdlpConfSidecar(conf),
  ];
  const desc = descriptionSidecar(video.title, video.description);
  if (desc) sidecars.push(desc);
  const vtt = chaptersVttSidecar(video.title, chapters);
  if (vtt) sidecars.push(vtt);
  const cue = audioCueSheetSidecar(video, chapters);
  if (cue) sidecars.push(cue);

  const files: Record<string, Uint8Array> = {};
  for (const sc of sidecars) {
    files[sc.filename] = strToU8(sc.content);
  }
  return {
    bytes: zipSync(files, { level: 6 }),
    filename: `${safeStem(video.title)}-archive-bundle.zip`,
    fileCount: sidecars.length,
  };
}

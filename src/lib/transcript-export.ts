import { strToU8, zipSync } from "fflate";
import type { Chapter } from "./chapters.ts";
import {
  cuesToAnkiTsv,
  cuesToAss,
  cuesToAudacityLabels,
  cuesToCsv,
  cuesToLrc,
  cuesToMarkdown,
  cuesToStandaloneHtml,
  type TranscriptSource,
} from "./transcript-tools.ts";
import { toast } from "./lazy-toast.ts";
import {
  AI_PROMPT_TEMPLATES,
  cuesToJson,
  cuesToPlainText,
  cuesToSrt,
  cuesToTimestampedText,
  cuesToVtt,
  type TranscriptCue,
} from "./transcript.ts";
import { exportNLETimeline, type NLEExportFormat } from "./nle-export.ts";
import type { ResolvedVideo } from "@/lib/youtube";

function downloadBlob(content: string, mime: string, filename: string) {
  const blob = new Blob([content], { type: mime });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.style.display = "none";
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(blobUrl);
}

function safeTitle(title: string) {
  return title.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 50);
}

export async function copyTranscript(
  format: "plain" | "timestamped" | "srt" | "vtt" | "json",
  cues: TranscriptCue[],
  onCopied: (format: string) => void,
) {
  if (!cues.length) return;
  const content =
    format === "plain"
      ? cuesToPlainText(cues)
      : format === "timestamped"
        ? cuesToTimestampedText(cues)
        : format === "srt"
          ? cuesToSrt(cues)
          : format === "vtt"
            ? cuesToVtt(cues)
            : cuesToJson(cues);
  try {
    await navigator.clipboard.writeText(content);
    onCopied(format);
    toast.success(`Copied ${format.toUpperCase()} transcript to clipboard!`);
  } catch {
    toast.error("Couldn’t copy to clipboard.");
  }
}

const downloads = {
  txt: { serialize: cuesToTimestampedText, mime: "text/plain;charset=utf-8" },
  srt: { serialize: cuesToSrt, mime: "application/x-subrip;charset=utf-8" },
  vtt: { serialize: cuesToVtt, mime: "text/vtt;charset=utf-8" },
  json: { serialize: cuesToJson, mime: "application/json;charset=utf-8" },
};

export function serializeTranscriptFile(format: keyof typeof downloads, cues: TranscriptCue[]) {
  const { serialize, mime } = downloads[format];
  return { content: serialize(cues), mime };
}

export function downloadTranscriptFile(
  format: keyof typeof downloads,
  cues: TranscriptCue[],
  video: ResolvedVideo,
) {
  if (!cues.length) return;
  const pack = serializeTranscriptFile(format, cues);
  downloadBlob(pack.content, pack.mime, `${safeTitle(video.title)}-transcript.${format}`);
  toast.success(`Downloaded .${format} transcript file!`);
}

export function buildTranscriptZip(stem: string, cues: TranscriptCue[], video: TranscriptSource, chapters: Chapter[]) {
  return zipSync({
    [`${stem}.srt`]: strToU8(cuesToSrt(cues)),
    [`${stem}.vtt`]: strToU8(cuesToVtt(cues)),
    [`${stem}.txt`]: strToU8(cuesToPlainText(cues)),
    [`${stem}.md`]: strToU8(cuesToMarkdown(cues, video, chapters)),
    [`${stem}.csv`]: strToU8(cuesToCsv(cues)),
    [`${stem}.ass`]: strToU8(cuesToAss(cues, video.title)),
    [`${stem}.lrc`]: strToU8(cuesToLrc(cues, video)),
    [`${stem}.anki.tsv`]: strToU8(cuesToAnkiTsv(cues, video)),
    [`${stem}.html`]: strToU8(cuesToStandaloneHtml(cues, video)),
    [`${stem}.labels.txt`]: strToU8(cuesToAudacityLabels(cues)),
    [`${stem}.json`]: strToU8(cuesToJson(cues)),
  });
}

export function exportNleFile(formatId: NLEExportFormat, cues: TranscriptCue[], video: ResolvedVideo, fps: number) {
  if (!cues.length) return;
  const exported = exportNLETimeline(formatId, cues, { sequenceTitle: video.title, fps });
  downloadBlob(exported.content, exported.mimeType, exported.filename);
  toast.success(`Exported ${exported.filename} for ${formatId}!`);
}

export async function copyAiPrompt(
  template: (typeof AI_PROMPT_TEMPLATES)[0],
  cues: TranscriptCue[],
  video: ResolvedVideo,
  onCopied: (id: string) => void,
) {
  if (!cues.length) return;
  try {
    await navigator.clipboard.writeText(template.prompt(video.title, cuesToPlainText(cues)));
    onCopied(template.id);
    toast.success(`Copied "${template.name}" prompt to clipboard!`);
  } catch {
    toast.error("Couldn’t copy prompt to clipboard.");
  }
}

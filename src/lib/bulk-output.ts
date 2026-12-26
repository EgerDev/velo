import type { BulkItem } from "./bulk-download.ts";
import {
  DEFAULT_OUTPUT_TEMPLATE, renderOutputTemplate, validateOutputTemplate, type FilenameSanitizationMode,
} from "./output-template.ts";

export const LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE = "{title}-{id}-transcripts.{ext}";

export function transcriptBatchZipFilename(date = new Date()): string {
  return `velo-transcripts-${date.toISOString().slice(0, 10)}.zip`;
}

export function channelIdFromAuthor(url?: string | null) {
  return url?.match(/\/channel\/(UC[\w-]{22})(?:[/?#]|$)/)?.[1] ?? null;
}

export type BulkOutputMetadata = Pick<BulkItem, "collectionTitle" | "collectionIndex" | "customFilename" | "channelId"> & {
  author?: string | null;
  sanitizationMode?: FilenameSanitizationMode;
};

export function bulkOutputName(
  item: BulkOutputMetadata & Pick<BulkItem, "title" | "id" | "preset">,
  outputTemplate = DEFAULT_OUTPUT_TEMPLATE,
  mediaExt?: string,
): string {
  const transcript = item.preset === "transcript";
  const ext = transcript ? "zip" : mediaExt || (item.preset === "audio" ? "m4a" : "mp4");
  const custom = item.customFilename?.trim().replace(/[/\\?%*:|"<>]/g, "_").replace(/\.[a-z0-9]{1,5}$/i, "");
  let template = validateOutputTemplate(outputTemplate) ? DEFAULT_OUTPUT_TEMPLATE : outputTemplate.trim() || DEFAULT_OUTPUT_TEMPLATE;
  if (custom) template = DEFAULT_OUTPUT_TEMPLATE;
  else if (transcript && template === DEFAULT_OUTPUT_TEMPLATE) {
    template = item.collectionIndex ? "{index} - " + LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE : LEGACY_TRANSCRIPT_OUTPUT_TEMPLATE;
  }
  const rendered = renderOutputTemplate(template, {
    title: custom || item.title || `video-${item.id}`,
    id: item.id, ext, author: item.author, channelId: item.channelId, preset: item.preset,
    index: custom ? null : item.collectionIndex,
    playlist: item.collectionTitle,
    sanitizationMode: item.sanitizationMode,
  });
  // A missing token can leave only the extension, and {ext} may also
  // appear before other text. Keep the picker, fallback and ZIP names equal.
  const lower = rendered.toLowerCase();
  const suffix = "." + ext.toLowerCase();
  if (lower.endsWith(suffix) && lower.length > suffix.length) return rendered;
  const bare = lower === ext.toLowerCase() || lower === suffix;
  return renderOutputTemplate(DEFAULT_OUTPUT_TEMPLATE, {
    id: item.id, title: bare ? item.id : rendered, ext,
    sanitizationMode: item.sanitizationMode,
  });
}

/** Use the same collision rule in previews, nested archives and individual downloads. */
export function uniqueTranscriptName(name: string, used: Set<string>) {
  let candidate = name;
  const base = name.replace(/\.zip$/i, "");
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base}-${i}.zip`;
  used.add(candidate.toLowerCase());
  return candidate;
}

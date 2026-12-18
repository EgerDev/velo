import { fileBasename, stripUnsafeFilenameChars } from "./safe-filename.ts";

export const DEFAULT_OUTPUT_TEMPLATE = "{title}.{ext}";
export const OUTPUT_TEMPLATE_MAX_LENGTH = 160;

export type OutputTemplateContext = {
  title?: string | null;
  id: string;
  author?: string | null;
  ext: string;
  preset?: string | null;
  index?: number | null;
  playlist?: string | null;
};

const TOKENS = new Set(["title", "id", "author", "uploader", "preset", "index", "playlist", "ext"]);
const TOKEN_RE = /\{([a-z][a-z0-9_]*)\}/g;
const VALIDATION_TOKEN_RE = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

export function validateOutputTemplate(template: string): string | null {
  for (const match of template.matchAll(VALIDATION_TOKEN_RE)) {
    const token = match[1];
    if (!TOKENS.has(token)) return `Unknown filename token: ${token}`;
  }
  return null;
}

function tokenValue(name: string, context: OutputTemplateContext): string {
  switch (name) {
    case "title":
      return context.title?.trim() || "video";
    case "id":
      return context.id;
    case "author":
    case "uploader":
      return context.author?.trim() || "";
    case "preset":
      return context.preset?.trim() || "";
    case "index":
      return typeof context.index === "number" && Number.isFinite(context.index)
        ? String(Math.max(1, Math.floor(context.index))).padStart(2, "0")
        : "";
    case "playlist":
      return context.playlist?.trim() || "";
    case "ext":
      return context.ext;
    default:
      return "";
  }
}

function cleanExtension(ext: string): string {
  const cleaned = ext.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  return cleaned || "mp4";
}

function cleanupRenderedName(rendered: string): string {
  return stripUnsafeFilenameChars(rendered)
    .replace(/\s+/g, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/\[\s*\]/g, "")
    .replace(/(?:\s*[-–—_]\s*){2,}/g, " - ")
    .replace(/^[\s.–—_-]+|[\s.–—_-]+$/g, "")
    .trim();
}

function truncatePreservingExtension(filename: string, ext: string, max = OUTPUT_TEMPLATE_MAX_LENGTH): string {
  if (filename.length <= max) return filename;
  const suffix = `.${ext}`;
  const hasSuffix = filename.toLowerCase().endsWith(suffix);
  const base = hasSuffix ? filename.slice(0, -suffix.length) : filename;
  const baseMax = Math.max(1, max - (hasSuffix ? suffix.length : 0));
  const truncated = base.slice(0, baseMax).replace(/[\s.–—_-]+$/g, "") || "video";
  return hasSuffix ? `${truncated}${suffix}` : truncated.slice(0, max);
}


export function effectiveOutputTemplate(template: string, collectionIndex?: number | null): string {
  const requested = template.trim() || DEFAULT_OUTPUT_TEMPLATE;
  if (
    requested === DEFAULT_OUTPUT_TEMPLATE &&
    typeof collectionIndex === "number" &&
    Number.isFinite(collectionIndex) &&
    collectionIndex > 0
  ) {
    return "{index} - {title}.{ext}";
  }
  return requested;
}

export function renderOutputTemplate(template: string, context: OutputTemplateContext): string {
  const requested = effectiveOutputTemplate(template, context.index);
  const usable = validateOutputTemplate(requested) ? DEFAULT_OUTPUT_TEMPLATE : requested;
  const ext = cleanExtension(context.ext);
  const rendered = usable.replace(TOKEN_RE, (_, name: string) => tokenValue(name, { ...context, ext }));
  let filename = cleanupRenderedName(rendered);
  const suffix = `.${ext}`;
  if (!usable.includes("{ext}") && !filename.toLowerCase().endsWith(suffix)) {
    filename = `${filename}${suffix}`;
  }
  filename = fileBasename(filename, `${context.id}.${ext}`, 1000);
  return truncatePreservingExtension(filename, ext);
}

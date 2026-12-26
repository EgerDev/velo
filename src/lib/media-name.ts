import { looksLikeMediaFile } from "./iso-bmff.ts";

const CONTAINER_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/webm": "webm",
  "video/quicktime": "mov",
  "audio/opus": "opus",
  "audio/flac": "flac",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "application/zip": "zip",
};
const CONTAINER_EXTS = new Set([...Object.values(CONTAINER_EXT), "m3u8"]);

/**
 * A server-merged file carries its real container in Content-Type; the preset
 * only knows what it asked for. Swap the extension when both sides are known
 * containers. Unknown types and non-container names (`.info.json`) stay put.
 */
export function nameForBlob(filename: string, blob: Blob): string {
  const ext = CONTAINER_EXT[blob.type.split(";")[0].trim().toLowerCase()];
  if (!ext) return filename;
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return `${filename}.${ext}`;
  const current = filename.slice(dot + 1).toLowerCase();
  if (current === ext || !CONTAINER_EXTS.has(current)) return filename;
  return `${filename.slice(0, dot)}.${ext}`;
}

export function deliveredItag(headers: Headers, requested: number, exact = false): number {
  const value = headers.get("X-Velo-Itag");
  const actual = value === null ? requested : Number(value);
  if (!Number.isSafeInteger(actual) || actual < 1 || (exact && (value === null || actual !== requested))) {
    throw new Error(`The selected format ${requested} was not delivered. Choose another format.`);
  }
  return actual;
}

export function deliveredAudioItag(headers: Headers, requested?: number, exact = false): number | undefined {
  const value = headers.get("X-Velo-Audio-Itag");
  const actual = value === null ? undefined : Number(value);
  if ((actual !== undefined && (!Number.isSafeInteger(actual) || actual < 1)) || (exact && actual !== requested)) {
    throw new Error("The selected audio format was not delivered. Choose another format.");
  }
  return actual;
}

export function confirmDeliveredFormat(
  headers: Headers, requested: number, delivered: number, requestedAudio?: number, deliveredAudio?: number,
): string {
  if (requested === delivered && requestedAudio === deliveredAudio) return "";
  const height = Number(headers.get("X-Velo-Height"));
  const fps = Number(headers.get("X-Velo-Fps"));
  const quality = height > 0 ? `${height}p${fps > 0 ? ` ${fps} fps` : ""} · ` : "";
  const pair = (itag: number, audio?: number) => audio ? `${itag}+${audio}` : String(itag);
  const label = `${quality}Format ${pair(delivered, deliveredAudio)}`;
  if (!globalThis.confirm?.(`Requested format ${pair(requested, requestedAudio)} is unavailable. Save ${label} instead?`)) {
    throw new DOMException("aborted", "AbortError");
  }
  return label;
}

export type DeliveredFile = { itag: number; audioItag?: number; ext: string; title?: string };

export function validateExactQuality(
  headers: Headers,
  expected: { exact?: boolean; height?: number | null; fps?: number | null },
) {
  if (!expected.exact) return;
  const height = headers.get("X-Velo-Height");
  const fps = headers.get("X-Velo-Fps");
  if (expected.height && height !== null && Number(height) !== expected.height) {
    throw new Error(`The selected ${expected.height}p resolution was not delivered. Choose another format.`);
  }
  // Extractors may round NTSC rates (29.97 versus 30, 59.94 versus 60).
  if (expected.fps && fps !== null &&
      (!Number.isFinite(Number(fps)) || Math.abs(Number(fps) - expected.fps) > expected.fps * 0.002)) {
    throw new Error(`The selected ${expected.fps} fps frame rate was not delivered. Choose another format.`);
  }
}

// A signature proves a container family, not its exact subtype. MP4 and M4A
// share ISO BMFF, WebM and Matroska share EBML, and Opus may be in Ogg.
function containerFamily(ext: string) {
  if (["fmp4", "mp4", "m4a", "mov"].includes(ext)) return "mp4";
  if (ext === "mkv") return "webm";
  if (ext === "opus") return "ogg";
  return ext;
}

export async function validateMediaContainer(blob: Blob): Promise<Blob> {
  const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
  const actual = head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4
    ? "zip" : looksLikeMediaFile(head);
  const mime = blob.type.split(";")[0].trim().toLowerCase();
  if (mime === "video/mp2t" || actual === "ts") {
    throw new Error("The download returned an unverified transport stream. Choose another format.");
  }
  const declared = CONTAINER_EXT[mime];
  if (actual && declared && containerFamily(actual) !== containerFamily(declared)) {
    throw new Error(`The downloaded bytes do not match the declared ${declared.toUpperCase()} container.`);
  }
  return blob;
}

import { fileBasename } from "./safe-filename.ts";

export type MediaSections = {
  start: number;
  end: number;
};

export function validateMediaSections(sections: MediaSections): MediaSections {
  const { start, end } = sections;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 1) {
    throw new Error("Invalid media section: use a finite start at or after 0 and an end at least one second later.");
  }
  return { start, end };
}

export function mediaSectionsFromRange(
  start: number | undefined,
  end: number | undefined,
): MediaSections | undefined {
  if (start === undefined && end === undefined) return undefined;
  if (start === undefined || end === undefined) {
    throw new Error("Clip downloads need both start and end times.");
  }
  return validateMediaSections({ start, end });
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function rangePart(seconds: number): string {
  const centiseconds = Math.round(seconds * 100);
  const whole = Math.floor(centiseconds / 100);
  const fraction = centiseconds % 100;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const base = hours
    ? `${pad(hours)}h${pad(minutes)}m${pad(secs)}s`
    : `${pad(minutes)}m${pad(secs)}s`;
  return fraction ? `${base}${pad(fraction)}` : base;
}

export function clipRangeSlug(sections: MediaSections): string {
  const valid = validateMediaSections(sections);
  return `${rangePart(valid.start)}-${rangePart(valid.end)}`;
}

export function clipFilename(title: string, ext: string, sections: MediaSections): string {
  const cleanExt = ext.replace(/[^a-z0-9]/gi, "").toLowerCase() || "mp4";
  return `${fileBasename(title, "video", 96)} [${clipRangeSlug(sections)}].${cleanExt}`;
}

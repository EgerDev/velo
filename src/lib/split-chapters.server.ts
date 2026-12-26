import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DownloadError } from "./download-error.ts";
import { writeZipArchive } from "./zip-archive.server.ts";
import { normalizeArchivePostprocess, type ArchivePostprocessOptions } from "./archive-postprocess.ts";

function chapterSort(name: string): [number, string] {
  const match = /^chapter-(\d+)/.exec(name);
  return [match ? Number(match[1]) : Number.MAX_SAFE_INTEGER, name];
}

/** Package yt-dlp's chapter outputs. The unsplit original is intermediate input, not a deliverable. */
export async function packageSplitChapters(opts: { dir: string; signal?: AbortSignal }): Promise<string> {
  opts.signal?.throwIfAborted();
  const names = (await readdir(opts.dir))
    .filter((name) => name.startsWith("chapter-") && !name.endsWith(".part") && !name.endsWith(".ytdl"))
    .sort((a, b) => {
      const [an, at] = chapterSort(a);
      const [bn, bt] = chapterSort(b);
      return an - bn || at.localeCompare(bt);
    });
  if (!names.length) {
    throw new Error("This video has no chapters to split.");
  }
  const zipName = "media-chapters.zip";
  await writeZipArchive(
    join(opts.dir, zipName),
    names.map((name) => ({
      path: join(opts.dir, name),
      name: name.replace(/^chapter-/, ""),
    })),
    opts.signal,
  );
  return zipName;
}


export async function muxOutputFilename(
  dir: string,
  mediaFilename: string,
  postprocess?: Partial<ArchivePostprocessOptions>,
  signal?: AbortSignal,
): Promise<string> {
  if (!normalizeArchivePostprocess(postprocess).splitChapters) return mediaFilename;
  try {
    return await packageSplitChapters({ dir, signal });
  } catch (err) {
    signal?.throwIfAborted();
    const message = (err as NodeJS.ErrnoException)?.code === "ENOSPC"
      ? "The server ran out of space while writing the chapter ZIP."
      : err instanceof Error && err.message.includes("no chapters") ? err.message : "Could not create the chapter ZIP.";
    throw new DownloadError(message, "archive");
  }
}

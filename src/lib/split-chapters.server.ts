import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { writeZipArchive } from "./zip-archive.server.ts";
import { normalizeArchivePostprocess, type ArchivePostprocessOptions } from "./archive-postprocess.ts";

function chapterSort(name: string): [number, string] {
  const match = /^chapter-(\d+)/.exec(name);
  return [match ? Number(match[1]) : Number.MAX_SAFE_INTEGER, name];
}

/** Package yt-dlp's chapter outputs. The unsplit original is intermediate input, not a deliverable. */
export async function packageSplitChapters(opts: { dir: string }): Promise<string> {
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
  );
  return zipName;
}


export async function muxOutputFilename(
  dir: string,
  mediaFilename: string,
  postprocess?: Partial<ArchivePostprocessOptions>,
): Promise<string> {
  if (!normalizeArchivePostprocess(postprocess).splitChapters) return mediaFilename;
  return packageSplitChapters({ dir });
}

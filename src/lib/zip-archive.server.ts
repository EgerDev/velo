import { createReadStream, createWriteStream } from "node:fs";
import { lstat, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { Zip, type ZipInputFile } from "fflate";

export type ZipArchiveEntry = {
  path: string;
  name: string;
};

function zipEntryName(name: string): string {
  const cleaned = name
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
  if (!cleaned) throw new Error("ZIP entry needs a file name.");
  return cleaned;
}

// fflate emits stored entries synchronously. Yield one input chunk’s headers
// and payload at a time so pipeline can backpressure the reader and own *all*
// output errors, including errors before the first chunk or during finish.
async function* zipChunks(entries: readonly ZipArchiveEntry[], signal?: AbortSignal) {
  const chunks: Uint8Array[] = [];
  let zipError: Error | undefined;
  const zip = new Zip((err, chunk) => {
    if (err) zipError = err;
    else chunks.push(chunk);
  });
  try {
    for (const entry of entries) {
      const file: ZipInputFile = { filename: zipEntryName(entry.name), compression: 0, size: 0, crc: 0 };
      zip.add(file);
      if (zipError) throw zipError;
      yield* chunks.splice(0);
      for await (const chunk of createReadStream(entry.path, { highWaterMark: 256 * 1024, signal })) {
        file.size += chunk.byteLength;
        file.crc = crc32(chunk, file.crc);
        file.ondata!(null, chunk, false);
        if (zipError) throw zipError;
        yield* chunks.splice(0);
      }
      file.ondata!(null, new Uint8Array(0), true);
      if (zipError) throw zipError;
      yield* chunks.splice(0);
    }
    zip.end();
    if (zipError) throw zipError;
    yield* chunks;
  } finally {
    zip.terminate();
  }
}

export async function writeZipArchive(
  destPath: string, entries: readonly ZipArchiveEntry[], signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const output = createWriteStream(destPath);
  let opened = false;
  output.once("open", () => { opened = true; });
  try {
    await pipeline(
      (context?: { signal: AbortSignal }) => zipChunks(entries, context?.signal ?? signal),
      output,
      { signal },
    );
  } catch (err) {
    // Only remove a partial archive we actually opened. Never unlink a device.
    if (opened && (await lstat(destPath).catch(() => null))?.isFile()) {
      await unlink(destPath).catch(() => undefined);
    }
    throw err;
  }
}

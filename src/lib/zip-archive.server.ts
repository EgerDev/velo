import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { once } from "node:events";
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

function writeChunk(stream: WriteStream, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      stream.off("drain", onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.off("error", onError);
      resolve();
    };
    stream.once("error", onError);
    if (stream.write(chunk)) {
      stream.off("error", onError);
      resolve();
    } else {
      stream.once("drain", onDrain);
    }
  });
}

/**
 * Store already-compressed media in a ZIP without loading the chapter files
 * into memory. fflate emits stored entries synchronously, so writes are
 * chained and awaited after every source chunk; that keeps backpressure real
 * instead of buffering a multi-hundred-megabyte video in the stream queue.
 */
export async function writeZipArchive(destPath: string, entries: readonly ZipArchiveEntry[]): Promise<void> {
  const output = createWriteStream(destPath);
  let zipError: Error | null = null;
  let chain: Promise<void> = Promise.resolve();
  const finished = once(output, "finish");
  const zip = new Zip((err, chunk, final) => {
    if (err) zipError = err;
    chain = chain.then(() => writeChunk(output, chunk));
    if (final) {
      chain = chain.then(async () => {
        output.end();
        await finished;
      });
    }
  });

  try {
    for (const entry of entries) {
      // Supply a stored entry directly. Node computes the running checksum
      // in native code while fflate still owns all ZIP headers and offsets.
      const file: ZipInputFile = { filename: zipEntryName(entry.name), compression: 0, size: 0, crc: 0 };
      zip.add(file);
      for await (const chunk of createReadStream(entry.path, { highWaterMark: 256 * 1024 })) {
        file.size += chunk.byteLength;
        file.crc = crc32(chunk, file.crc);
        file.ondata!(null, chunk, false);
        await chain;
        if (zipError) throw zipError;
      }
      file.ondata!(null, new Uint8Array(0), true);
      await chain;
      if (zipError) throw zipError;
    }
    zip.end();
    await chain;
    if (zipError) throw zipError;
  } catch (err) {
    zip.terminate();
    output.destroy();
    throw err;
  }
}

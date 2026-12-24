import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { once } from "node:events";
import { Zip, ZipPassThrough } from "fflate";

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
 * into memory. fflate emits synchronously for ZipPassThrough, so writes are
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
      const file = new ZipPassThrough(zipEntryName(entry.name));
      zip.add(file);
      for await (const chunk of createReadStream(entry.path, { highWaterMark: 256 * 1024 })) {
        file.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk), false);
        await chain;
        if (zipError) throw zipError;
      }
      file.push(new Uint8Array(0), true);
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

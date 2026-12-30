import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import worker from "../../scripts/public_media.py?raw";
import {
  acquireYtdlpSlot,
  looksLikeMediaFile,
  mediaFileResponse,
  isQueueError,
} from "./download-pool.server";
import { readGuestId, userIdFromDownloadRequest } from "./guest-limit.server";

const operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("resolve"), url: z.string().max(4096).url() }).strict(),
  z
    .object({
      op: z.literal("save"),
      lookupId: z.string().uuid(),
      choiceId: z.string().uuid(),
      clip: z
        .object({ start: z.number().min(0), end: z.number().max(86400) })
        .strict()
        .refine(({ start, end }) => end > start && end - start <= 600)
        .optional(),
    })
    .strict(),
]);
const extension = z.enum(["mp4", "webm", "mov", "mkv", "vtt", "srt"]);
const metadata = z.object({
  source: z.string(),
  title: z.string(),
  duration: z.number().nullable(),
  choices: z
    .array(
      z.object({
        video: z.string().optional(),
        audio: z.string().nullable().optional(),
        caption: z.string().optional(),
        label: z.string(),
        ext: extension,
      }),
    )
    .min(1),
});
type Track = z.infer<typeof metadata>["choices"][number];
const lookups = new Map<
  string,
  {
    owner: string;
    url: string;
    expires: number;
    choices: Map<string, Track>;
  }
>();
const error = (message: string, status: number) => Response.json({ error: message }, { status });
const csv = (value = "") =>
  value
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function runJob(dir: string, job: object, signal: AbortSignal, timeout: number) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.env.VELO_MEDIA_PYTHON || "python3", ["-I", "-c", worker], {
      cwd: dir,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        VELO_MEDIA_FFMPEG: process.env.VELO_MEDIA_FFMPEG,
        PATH: "/usr/bin:/bin",
        HOME: dir,
        TMPDIR: dir,
        LANG: "C.UTF-8",
      },
    });
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already exited */
        }
      }
    };
    const timer = setTimeout(stop, timeout);
    signal.addEventListener("abort", stop, { once: true });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (output.length > 65536) stop();
    });
    child.stdin.on("error", stop);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (code !== 0 || signal.aborted) reject(new Error("Media job failed"));
      else resolve(output);
    });
    child.stdin.end(
      JSON.stringify({
        ...job,
        hosts: csv(process.env.VELO_MEDIA_HOSTS),
        disabled: csv(process.env.VELO_DISABLED_PROVIDERS),
      }),
    );
  });
}

async function readInput(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(16384);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function prepareMedia(request: Request) {
  if (
    Number(request.headers.get("content-length")) > 16384 ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return error("Invalid request.", 400);
  const parsed = operation.safeParse(await readInput(request));
  if (!parsed.success) return error("Check the link or clip times and try again.", 400);
  const input = parsed.data;
  const user = await userIdFromDownloadRequest(request);
  const guest = readGuestId(request);
  const owner = user ? "user:" + user : guest ? "guest:" + guest : null;
  if (!owner) return error("Enable browser storage to fetch a video.", 400);
  const { signal } = request;
  let job: object;
  let track: Track | undefined;
  if (input.op === "resolve") {
    const url = new URL(input.url);
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      return error("Use a public HTTPS video link.", 400);
    url.hash = "";
    input.url = url.href;
    job = { url: input.url };
  } else {
    const match = lookups.get(input.lookupId);
    track = match?.choices.get(input.choiceId);
    if (
      !match ||
      match.owner !== owner ||
      match.expires <= Date.now() ||
      !track ||
      (track.caption && input.clip)
    )
      return error("Fetch this video again to refresh its options.", 410);
    job = { url: match.url, choice: track, clip: input.clip };
  }
  return { op: input.op, execute: () => executeMedia(input, owner, job, track, signal) };
}

async function executeMedia(
  input: z.infer<typeof operation>,
  owner: string,
  job: object,
  track: Track | undefined,
  signal: AbortSignal,
): Promise<Response> {
  let dir: string | undefined;
  let release: (() => void) | undefined;
  let streaming = false;
  const cleanup = () => {
    if (dir) void rm(dir, { recursive: true, force: true }).catch(() => {});
    release?.();
  };
  try {
    release = await acquireYtdlpSlot(signal);
    dir = await mkdtemp(join(tmpdir(), "velo-public-"));
    const result = JSON.parse(
      await runJob(dir, job, signal, input.op === "resolve" ? 35000 : 180000),
    );
    if (result.unavailable) {
      return error(
        "This site didn’t provide a public video. Login-only, protected and live videos aren’t supported.",
        422,
      );
    }
    if (input.op === "resolve") {
      if (result.unsupported)
        return error(
          "This site isn’t supported. Try a public video from Vimeo or a supported direct link.",
          422,
        );
      const { choices, ...display } = metadata.parse(result);
      const lookupId = randomUUID();
      const options = new Map<string, Track>(choices.map((c) => [randomUUID(), c]));
      if (lookups.size >= 128) lookups.delete(lookups.keys().next().value!);
      lookups.set(lookupId, {
        owner,
        url: input.url,
        choices: options,
        expires: Date.now() + 600000,
      });
      setTimeout(() => lookups.delete(lookupId), 600000).unref();
      return Response.json(
        {
          ...display,
          lookupId,
          choices: Array.from(options, ([id, { label, ext, caption }]) => ({
            id,
            label,
            ext,
            caption,
          })),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const ext = extension.parse(result.ext);
    if (ext !== (input.clip ? "mp4" : track?.ext)) throw new Error("Unexpected format");
    const file = join(dir, "output." + ext);
    const { size } = await stat(file);
    if (track?.caption && size <= 1048576)
      return new Response(await readFile(file), {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="captions.' + ext + '"',
          "Cache-Control": "no-store",
        },
      });
    if (size > 256 * 1024 ** 2 || !(await looksLikeMediaFile(file)))
      throw new Error("Invalid file");
    const response = mediaFileResponse(
      file,
      "video." + ext,
      "public",
      "none",
      size,
      cleanup,
      undefined,
      signal,
    );
    streaming = true;
    return response;
  } catch (e) {
    if (isQueueError(e)) return error("Velo is busy. Try again shortly.", 503);
    return error(
      "Couldn’t read this video. Use a public, unprotected recording under 256 MB and check the link or clip times.",
      422,
    );
  } finally {
    if (!streaming) cleanup();
  }
}

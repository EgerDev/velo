// Run against a local production preview built from this checkout. FFmpeg
// supplies synthetic tracks and independently decodes the browser's output.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = new URL(checkedUrl(process.argv[2] || "http://127.0.0.1:8081/")).origin;
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const asset = readdirSync(".vercel/output/static/assets").find((file) => /^mux-client-.*\.js$/.test(file));
assert.ok(asset, "Build the browser muxer before running this smoke test");

const dir = mkdtempSync(join(tmpdir(), "velo-mux-"));
function track(name, input, codec) {
  const path = join(dir, name);
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", input, "-threads", "1", "-c", codec, path]);
  return readFileSync(path).toString("base64");
}

let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route(origin + "/", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(origin + "/");
  for (const [ext, videoCodec, audioCodec] of [["mp4", "libx264", "aac"], ["webm", "libvpx-vp9", "libopus"]]) {
    const video = track("video." + ext, "testsrc2=duration=2:size=320x180:rate=25", videoCodec);
    const audio = track("audio." + ext, "sine=frequency=440:duration=2:sample_rate=48000", audioCodec);
    const result = await page.evaluate(async ({ video, audio, asset, ext }) => {
      const { muxVideoAudio } = await import("/assets/" + asset);
      const blob = (data) => new Blob([Uint8Array.fromBase64(data)]);
      const controller = new AbortController();
      const pending = muxVideoAudio(blob(video), blob(audio), ext, undefined, controller.signal);
      controller.abort();
      const aborted = await pending.then(() => false, (err) => err.name === "AbortError");
      const retry = await muxVideoAudio(blob(video), blob(audio), ext);
      return { aborted, data: new Uint8Array(await retry.arrayBuffer()).toBase64() };
    }, { video, audio, asset, ext });
    assert.ok(result.aborted, "Cancellation during setup should interrupt the mux");
    const path = join(dir, "out." + ext);
    writeFileSync(path, Buffer.from(result.data, "base64"));
    const decode = (stream, args) => execFileSync(ffmpeg, [
      "-v", "error", "-xerror", "-i", path, "-map", stream, ...args, "pipe:1",
    ], { maxBuffer: 8 * 1024 * 1024 });
    const frames = decode("0:v:0", ["-pix_fmt", "yuv420p", "-f", "rawvideo"]);
    assert.equal(frames.length, 50 * 320 * 180 * 1.5);
    const pcm = decode("0:a:0", ["-ac", "1", "-ar", "48000", "-f", "s16le"]);
    const seconds = pcm.length / 96000;
    assert.ok(Math.abs(seconds - 2) < 0.1, String(seconds));
    console.log(ext, "cancelled during setup, retried, decoded 50 frames and", seconds, "seconds of audio");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
  await browser?.close();
}

// Run against a local production preview. FFMPEG_PATH can point to a local
// native FFmpeg binary. The app itself must convert the synthetic input in WASM.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";
import { downloadCacheVariant } from "../src/lib/archive-postprocess.ts";

const origin = new URL(checkedUrl(process.argv[2] || "http://127.0.0.1:8081/")).origin;
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const sample = execFileSync(ffmpeg, [
  "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
  "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
]);
const id = "aaaaaaaaaaa";
const audio = {
  id: "audio", itag: 140, kind: "audio", title: "AAC", ext: "m4a", codec: "AAC",
  size: sample.length, hasAudio: true, availability: "ready", height: null,
};
const video = {
  id, title: "Encoder fixture", duration: 2, author: "Synthetic", thumbnail: "/favicon.svg",
  url: "https://www.youtube.com/watch?v=" + id, isLive: false, isUpcoming: false,
  presets: [audio], formats: [{ ...audio, mime: "audio/mp4", hasVideo: false, isOriginal: true }],
  captions: [],
};
const config = JSON.parse(readFileSync(".vercel/output/config.json", "utf8"));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ body: "", contentType: "text/javascript" });
    if (url.pathname.startsWith("/_serverFn/")) return route.fulfill({ json: { result: video } });
    if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: null });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, body: "" });
    return route.continue();
  });
  const wasm = [];
  const isCore = (url) => /\/ffmpeg-core-[\w-]+\.wasm$/.test(new URL(url).pathname);
  page.on("request", (request) => { if (isCore(request.url())) wasm.push(request.url()); });
  await page.goto(origin + "/?v=" + id);
  await page.getByRole("heading", { name: video.title, exact: true }).first().waitFor();
  await page.evaluate(async ({ key, id, bytes }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("velo-media", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "key" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put({
      key, owner: "guest", videoId: id, itag: 140, filename: "source.m4a", savedAt: Date.now(),
      blob: new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: "audio/mp4" }),
    });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, { key: `guest:${id}:140:${downloadCacheVariant(audio)}`, id, bytes: sample.toString("base64") });
  const response = page.waitForResponse((r) => isCore(r.url()), { timeout: 45000 });
  const [core, file] = await Promise.all([
    response, page.waitForEvent("download", { timeout: 45000 }),
    (async () => {
      await page.getByRole("button", { name: /Audio Only/i }).first().click();
      await page.getByRole("button", { name: /Convert to MP3/i }).first().click();
    })(),
  ]);
  assert.equal(core.status(), 200);
  assert.equal(core.headers()["content-type"], "application/wasm");
  assert.equal(wasm.length, 1);
  const path = new URL(core.url()).pathname;
  assert.ok(config.routes.some((r) => r.headers?.["Content-Type"] === "application/wasm" &&
    new RegExp(r.src).test(path)), "Vercel output needs an explicit WASM header");
  assert.match(file.suggestedFilename(), /\.mp3$/i);
  const pcm = execFileSync(ffmpeg, ["-v", "error", "-i", await file.path(), "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
  const duration = pcm.length / 96000;
  assert.ok(Math.abs(duration - 2) < 0.1, String(duration));
  console.log("One WASM request, correct preview and deployment headers, decoded MP3 duration", duration);
} finally {
  await browser.close();
}

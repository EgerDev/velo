// Exercise production chunks without a listener, credentials or upstream requests.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
import { cuesToSrt, formatTime } from "../src/lib/transcript.ts";

assert.ok(!process.env.DATABASE_URL, "Unset DATABASE_URL for the local benchmark");
const { default: app } = await import("../.vercel/output/functions/__server.func/index.mjs");
const origin = "https://velo.test";
const response = await app.fetch(new Request(origin));
assert.equal(response.status, 200);
const html = await response.text();
const login = await (await app.fetch(new Request(origin + "/login"))).text();
const hit = {
  id: "jNQXAC9IVRw",
  title: "Synthetic result",
  author: "Example",
  thumbnail: "/favicon.svg",
  duration: 180,
  views: null,
  published: null,
};
const video = {
  ...hit,
  title: "Synthetic video",
  url: "https://www.youtube.com/watch?v=" + hit.id,
  authorUrl: null,
  viewCount: null,
  likeCount: null,
  publishedAt: null,
  description: "",
  isLive: false,
  isUpcoming: false,
  formats: [],
  presets: [],
  captions: [],
  translationLanguages: [],
};
const srt = cuesToSrt(
  Array.from({ length: 6000 }, (_, id) => ({
    id,
    start: id * 2,
    end: id * 2 + 1.9,
    startFormatted: formatTime(id * 2),
    endFormatted: formatTime(id * 2 + 1.9),
    text: `This is a short example sentence about CPU usage for sample ${id}.`,
  })),
);

const browser = await chromium.launch();
try {
  console.log("Chromium", browser.version());
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(e.message);
  });
  const scripts = new Map();
  function report(label) {
    const files = [...scripts.values()];
    console.log(label, {
      requests: files.length,
      bytes: files.reduce((n, b) => n + b.length, 0),
      gzip: files.reduce((n, b) => n + gzipSync(b).length, 0),
      videoPanel: [...scripts.keys()].some((p) => p.includes("video-panel-")),
    });
  }
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === "/login") return route.fulfill({ contentType: "text/html", body: login });
    if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (/^\/assets\/[\w.-]+$/.test(path) || path === "/favicon.svg") {
      const file = ".vercel/output/static" + path;
      if (path.endsWith(".js")) scripts.set(path, await readFile(file));
      return route.fulfill({ path: file });
    }
    if (route.request().method() === "POST" && path.startsWith("/_serverFn/")) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const body = route.request().postData() ?? "";
      return route.fulfill({ json: { result: body.includes(hit.id) ? video : [hit] } });
    }
    return route.fulfill({ json: null });
  });
  await page.goto(origin, { waitUntil: "networkidle" });
  report("home");
  await page.locator('input[name="url"]').fill("example search");
  await page.locator('input[name="url"]').press("Enter");
  await page.getByText(hit.title, { exact: true }).first().waitFor();
  await page.waitForLoadState("networkidle");
  report("home + search");
  await page.locator('input[name="url"]').fill("");
  await page.getByRole("tab", { name: "Transcript" }).click();
  await page
    .locator('input[accept*=".srt"]')
    .setInputFiles({ name: "sample.srt", mimeType: "text/plain", buffer: Buffer.from(srt) });
  await page.getByText("Showing 6000 of 6000 cues").waitFor();
  await page.waitForLoadState("networkidle");
  // Measure actual click-to-DOM-update, excluding Playwright and scroll time.
  const durations = await page.evaluate(async () => {
    const samples = [];
    for (let i = 0; i < 16; i++) {
      await new Promise(requestAnimationFrame);
      const remove = i % 2 === 0;
      const trigger = remove ? "Remove unwanted section" : "Restore cue";
      const expected = remove ? "Restore cue" : "Remove unwanted section";
      const start = performance.now();
      await new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[title="' + expected + '"]')) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        });
        const timer = setTimeout(() => reject(new Error("Cue edit did not commit")), 3000);
        observer.observe(document.body, { attributes: true, childList: true, subtree: true });
        document.querySelector('[title="' + trigger + '"]').click();
      });
      if (i >= 2) samples.push(performance.now() - start);
    }
    return samples;
  });
  const sorted = durations.toSorted((a, b) => a - b);
  console.log("edit ms", JSON.stringify({ median: (sorted[6] + sorted[7]) / 2, durations }));
  await page
    .locator('[title="Remove unwanted section"]')
    .first()
    .evaluate((button) => button.click());
  await page.getByText("Insights & Redact").click();
  await page.getByText("Flesch Ease").waitFor();
  await page.getByText("Sync & QA", { exact: false }).first().click();
  await page.getByText("Diff (0 edited, 1 removed)").waitFor();
  await page.getByText("Restore All").click();
  await page.getByText("Paragraphs", { exact: true }).click();
  await page.getByText("1200 paragraphs").waitFor();
  await page.getByRole("tab", { name: "Single video" }).click();
  await page.locator('input[name="url"]').fill(video.url);
  await page.locator('input[name="url"]').press("Enter");
  await page.getByRole("heading", { name: video.title, exact: true }).waitFor();
  scripts.clear();
  await page.goto(origin + "/login", { waitUntil: "networkidle" });
  await page.locator('input[type="email"]').waitFor();
  report("login");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

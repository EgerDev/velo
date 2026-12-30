// Opt-in live check against a running Velo instance and the CC0 MDN sample.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv[2] || "http://127.0.0.1:8081/");
const url = "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4";
const request = (id, payload, site = "same-origin") =>
  fetch(new URL("/api/media", origin), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Sec-Fetch-Site": site, "X-Velo-Guest": id },
    body: JSON.stringify(payload),
  });
const guest = crypto.randomUUID();
const payload = { op: "resolve", url };
assert.equal((await request(guest, payload, "same-site")).status, 403);
assert.equal((await request(guest, { ...payload, cookies: "not-accepted" })).status, 400);
const result = await request(guest, payload);
assert.equal(result.status, 200);
const media = await result.json();
assert(!JSON.stringify(media).includes("https:"));
const save = { op: "save", lookupId: media.lookupId, choiceId: media.choices[0].id };
assert.equal((await request(crypto.randomUUID(), save)).status, 410);
assert.equal((await request(guest, { ...save, choiceId: crypto.randomUUID() })).status, 410);
assert.equal((await request(guest, { ...save, clip: { start: 0, end: 601 } })).status, 400);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({
    acceptDownloads: true,
    viewport: { width: 375, height: 820 },
  });
  await page.addInitScript(() => {
    delete window.showSaveFilePicker;
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin + "#media=" + encodeURIComponent(url));
  const panel = page.getByRole("region", { name: "Video options" });
  await panel.waitFor();
  assert(!page.url().includes("media="));
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert(
    !(await page.evaluate(() => Object.values(sessionStorage).join(",").includes("flower.mp4"))),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  async function download(name) {
    const [file] = await Promise.all([page.waitForEvent("download"), button(name).click()]);
    assert.match(file.suggestedFilename(), /\.mp4$/);
    const { size } = await stat(await file.path());
    assert(size > 2048);
    return size;
  }
  await button("Clip & Cut").click();
  await page.getByLabel("End (s)").fill("1");
  const clipSize = await download("Save clip");
  await button("Clip & Cut").click();
  const originalSize = await download("Download");
  assert(clipSize < originalSize);
  await button("Download").click();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await panel.getByText("Save cancelled.").waitFor();
  const box = page.getByRole("textbox", { name: "Video link or search YouTube" });
  await box.fill("https://example.org/unsupported?token=test");
  await box.press("Enter");
  await page.getByText(/This site isn’t supported/).waitFor();
  assert(
    !(await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }).includes("token=test"),
    )),
  );
  await page.goto(origin + "?tab=bulk");
  await page.getByLabel("Video links to queue").fill(url + "\n" + url);
  await button("Add to Queue").click();
  await page.getByText("Other sites (1)").waitFor();
  assert.equal(await download("Download best available"), originalSize);
  assert.deepEqual(errors, []);
  console.log("Passed media API, link handoff, privacy, clipping, cancellation and bulk saves.");
} finally {
  await browser.close();
}

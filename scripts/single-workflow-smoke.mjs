// Run against a local production preview with the default guest sign-in UI.
// No live media or accounts. Requests for media and metadata never leave Playwright.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = new URL(checkedUrl(process.argv[2] || "http://127.0.0.1:8081/")).origin;
const first = "aaaaaaaaaaa";
const second = "bbbbbbbbbbb";
const unavailable = "ccccccccccc";
const fixture = (id) => {
  const video = {
    id: "quick",
    itag: 18,
    kind: "av",
    title: "360p",
    hint: "Fixture",
    ext: "mp4",
    codec: "H.264",
    size: 4096,
    height: 360,
    hasAudio: true,
    availability: "ready",
  };
  const audio = {
    ...video,
    id: "audio",
    itag: 140,
    kind: "audio",
    title: "AAC",
    height: null,
    ext: "m4a",
  };
  return {
    id,
    title: "Fixture " + id,
    author: "Synthetic",
    authorUrl: "https://www.youtube.com/@synthetic" + id,
    duration: 180,
    thumbnail: "/favicon.svg",
    url: "https://www.youtube.com/watch?v=" + id,
    isLive: false,
    isUpcoming: false,
    formats: [video, audio].map((preset) => ({
      ...preset,
      qualityLabel: preset.title,
      fps: preset.height ? 25 : null,
      isOriginal: true,
      hasVideo: Boolean(preset.height),
      mime: preset.height ? "video/mp4" : "audio/mp4",
    })),
    presets: [video, audio],
    captions: [],
  };
};
// Only a container signature and an identity marker are needed for the save path.
function bytes(start) {
  const data = Buffer.alloc(4096);
  data.write("ftypisom", 4);
  data.writeUInt32LE(start ?? 0, 32);
  return data;
}

const browser = await chromium.launch();
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      hasTouch: width === 390,
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(10000);
    const saves = [];
    const lookups = [];
    const downloads = [];
    const errors = [];
    let barrier;
    const firstFeed = Promise.withResolvers();
    page.on("download", (download) => downloads.push(download));
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.showSaveFilePicker = undefined;
      window.abortedSaves = 0;
      const fetch = window.fetch;
      window.fetch = (url, init) => {
        if (String(url).endsWith("/api/builder")) {
          init.signal.addEventListener(
            "abort",
            () => {
              window.abortedSaves++;
            },
            { once: true },
          );
        }
        return fetch(url, init);
      };
    });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const body = request.postData() || "";
      if (url.origin === "https://www.youtube-nocookie.com") {
        return route.fulfill({
          contentType: "text/html",
          body: `<script>
            window.commands = [];
            window.addEventListener("message", (event) => {
              const message = JSON.parse(event.data);
              if (message.event === "listening") {
                parent.postMessage(JSON.stringify({
                  event: "infoDelivery", info: { currentTime: 143, playbackRate: 1.5 }
                }), event.origin);
              }
              if (message.event === "command") window.commands.push(message);
            });
          </script>`,
        });
      }
      if (url.origin !== origin) return route.fulfill({ body: "", contentType: "text/javascript" });
      if (url.pathname.startsWith("/_serverFn/")) {
        const id = body.match(/a{11}|b{11}|c{11}/)?.[0];
        if (id) lookups.push(id);
        if (id === unavailable)
          return route.fulfill({ status: 503, json: { error: "Unavailable" } });
        const result = body.includes("query") ? [fixture(second)] : id ? fixture(id) : null;
        return route.fulfill({ json: { result } });
      }
      if (url.pathname === "/api/builder") {
        const input = JSON.parse(body);
        saves.push(input);
        await barrier?.promise;
        return route
          .fulfill({
            contentType: "video/mp4",
            headers: { "x-velo-itag": String(input.itag) },
            body: bytes(input.start),
          })
          .catch(() => {}); // closing the page can dispose a held route
      }
      if (url.pathname === "/api/feed") {
        const channel = url.searchParams.get("channel");
        const id = [first, second].find((id) => fixture(id).authorUrl === channel);
        if (id === first) await firstFeed.promise;
        const channelId = id ? "UC" + id.repeat(2) : url.searchParams.get("channelId");
        if (!channelId) return route.fulfill({ status: 400, json: {} });
        return route.fulfill({ json: { channelId, channelTitle: "Synthetic", videos: [] } });
      }
      if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: null });
      if (url.pathname.startsWith("/api/"))
        return route.fulfill({ status: 503, json: { error: "Unavailable" } });
      return route.continue();
    });

    const input = page.locator('[name="url"]');
    const enter = async (text) => {
      await input.fill(text);
      await input.press("Enter");
      await input.blur();
    };
    const heading = (id) =>
      page.getByRole("heading", { name: "Fixture " + id, exact: true }).first();
    const chord = () => page.keyboard.press("Control+Enter");
    const builder = () => page.waitForRequest("**/api/builder");
    const download = async (action) => {
      const [file] = await Promise.all([page.waitForEvent("download"), action()]);
      const stream = await file.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      return Buffer.concat(chunks);
    };

    await page.goto(origin);
    await input.waitFor();
    await page.evaluate((id) => {
      localStorage.setItem("velo-recent-searches:v1:guest", JSON.stringify(["returning search"]));
      localStorage.setItem("velo-bookmarks:v1:guest", JSON.stringify([{
        id: "note", videoId: id, videoTitle: "Timed fixture", timestampSec: 83, note: "Bookmark",
      }]));
    }, first);
    await page.reload();
    await page.getByRole("button", { name: "returning search", exact: true }).waitFor();
    assert.deepEqual(errors, []);

    await page.goto(origin + "/?v=" + unavailable + "&preset=audio&auto=1");
    await page.locator('main [role="alert"]').first().waitFor();
    await enter(first);
    await heading(first).waitFor();
    assert.match(await page.locator("[data-primary-save]").innerText(), /360p/);
    for (const [key, tab] of [["a", "audio"], ["t", "transcript"], ["v", "video"]]) {
      await page.keyboard.press(key);
      await page.locator(`[data-video-tab="${tab}"][aria-pressed="true"]:focus`).waitFor();
      if (tab === "audio") assert.match(await page.locator("[data-primary-save]").innerText(), /AAC/);
      if (tab === "transcript") await chord();
    }
    await Promise.all([
      page.waitForRequest("**/api/feed?channel=*"),
      page.getByRole("button", { name: "Watch Synthetic", exact: true }).click(),
    ]);
    await enter("test keyword");
    await page
      .getByText("Fixture " + second, { exact: true })
      .first()
      .waitFor();
    assert.equal(await heading(first).count(), 0);
    assert.equal(saves.length, 0);

    await page.getByRole("button", { name: "Watch channel Synthetic" }).first().click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("velo-watch:guest"))?.state.channels.length === 1);

    firstFeed.resolve();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("velo-watch:guest"))?.state.channels.length === 2);
    lookups.length = 0;
    await page.goto(origin + "/?tab=transcript&t=83&preset=audio&auto=1&v=" + first);
    await page.getByText("No subtitle or transcript tracks found for this video.").waitFor();
    assert.deepEqual(lookups, [first]);
    await page.locator('input[accept*=".srt"]').setInputFiles({
      name: "test.srt",
      mimeType: "text/plain",
      buffer: Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nLocal cue\n"),
    });
    const search = page.getByRole("textbox", { name: "Search transcript" });
    await search.fill("cue");
    await search.press("Control+Enter");
    await search.blur();
    await chord();
    await page.getByRole("tab", { name: "Single video" }).click();
    await heading(first).waitFor();
    assert.match(await page.locator("[data-primary-save]").innerText(), /AAC/);
    await page.getByRole("button", { name: /Share, Citations/ }).click();
    assert.equal(await page.getByLabel("Share timestamp in seconds").inputValue(), "83");
    assert.equal(saves.length, 0);

    await page.goto(origin + "/?tab=transcript&t=83&preset=audio&auto=1&v=" + first);
    await page.getByRole("button", { name: "Open in Video Downloader" }).click();
    await page.locator('[data-video-tab="audio"][aria-pressed="true"]').waitFor();
    assert.match(await page.locator("[data-primary-save]").innerText(), /AAC/);
    await page.getByRole("button", { name: /Share, Citations/ }).click();
    assert.equal(await page.getByLabel("Share timestamp in seconds").inputValue(), "83");
    assert.equal(saves.length, 0);

    for (const mode of ["Single video", "Bulk & playlists", "Transcript", "Channels"]) {
      await page.getByRole("tab", { name: mode, exact: true }).click();
      await page.getByRole("button", { name: /^Library/ }).click();
      await page.getByRole("tab", { name: "Notes (1)" }).click();
      const pending = page.waitForResponse((response) =>
        response.url().includes("/_serverFn/") && response.request().postData()?.includes("t=83"),
      );
      await page.getByTitle("Open video at timestamp").click();
      await pending;
      await page.locator("[data-header-panel]").waitFor({ state: "detached" });
      await heading(first).waitFor();
      await page.getByRole("button", { name: /Precision Time-Range Trimmer/ }).click();
      assert.equal(await page.locator("#video-panel-start").inputValue(), "01:23");
      await page.getByRole("button", { name: /Share, Citations/ }).click();
      assert.equal(await page.getByLabel("Share timestamp in seconds").inputValue(), "83");
    }
    const manual = page.getByRole("textbox", { name: "Text to copy" });
    const expected = fixture(first).url + "&t=83";
    for (const kind of ["denied", "missing", "success"]) {
      await page.evaluate((kind) => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: kind === "missing" ? undefined : { writeText: async (value) => {
            if (kind === "denied") throw new Error("Denied");
            window.copied = value;
          } },
        });
      }, kind);
      await page.getByRole("button", { name: "Clean URL", exact: true }).click();
      if (kind === "success") {
        await manual.waitFor({ state: "hidden" });
        assert.equal(await page.evaluate(() => window.copied), expected);
      } else {
        assert.equal(await manual.inputValue(), expected);
        assert.equal(await page.getByText("Copied Clean URL.").count(), 0);
      }
    }
    await page.getByRole("button", { name: "Play preview", exact: true }).click();
    assert.match(await page.locator("iframe[title^=Preview]").getAttribute("src"), /&start=83$/);
    // A minute of playback has elapsed since the initial bookmark.
    await page.getByRole("button", { name: "+10s", exact: true }).click();
    await page.getByRole("button", { name: "-10s", exact: true }).click();
    const player = page.frame({ url: /youtube-nocookie\.com\/embed/ });
    await player.waitForFunction(() => window.commands.length === 2);
    assert.deepEqual(await player.evaluate(() => window.commands.map(({ func, args }) => [func, ...args])), [
      ["seekTo", 153, true],
      ["seekTo", 143, true],
    ]);
    assert.equal(await page.getByRole("button", { name: "1.5×", exact: true }).getAttribute("aria-pressed"), "true");
    await enter(second);
    await heading(second).waitFor();
    await page.getByRole("button", { name: /Precision Time-Range Trimmer/ }).click();
    assert.equal(await page.locator("#video-panel-start").inputValue(), "00:00");

    const saved = await download(() => page.goto(origin + "/?v=" + first + "&auto=1"));
    assert.deepEqual(saved, bytes());
    assert.deepEqual(
      saves.map((s) => s.id),
      [first],
    );
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem("velo-history:guest"))?.items?.length === 1,
    );
    await page.evaluate(() => {
      const key = "velo-history:guest";
      const shelf = JSON.parse(localStorage.getItem(key));
      shelf.items.push({ ...shelf.items[0], clip: { start: 10, end: 15 }, duration: 5 });
      localStorage.setItem(key, JSON.stringify(shelf));
    });
    await page.goto(origin + "/?v=" + second);
    await heading(second).waitFor();
    const library = page.getByRole("button", { name: /^Library/ });
    await library.click();
    await chord();
    const clip = page.locator("article").filter({ hasText: "Clip " });
    const refetch = clip.getByRole("button", { name: "Fetch from YouTube again" });
    await refetch.waitFor();
    const clipBytes = await download(() => refetch.click());
    assert.deepEqual(clipBytes, bytes(10));
    assert.equal(saves.length, 2);
    assert.equal(saves[1].end, 15);
    assert.equal(saves[1].postprocess, undefined);
    assert.equal(saves[1].audioTrack, undefined);
    await page.keyboard.press("Escape");
    await library.click();
    assert.deepEqual(
      await download(() => clip.getByRole("button", { name: "Save copy" }).click()),
      bytes(10),
    );
    const full = page
      .locator("article")
      .filter({ hasNotText: "Clip " })
      .filter({ hasText: "Fixture " + first });
    assert.deepEqual(
      await download(() => full.getByRole("button", { name: "Save copy" }).click()),
      bytes(),
    );
    assert.equal(saves.length, 2);

    await page.goto(origin + "/?v=" + second);
    await heading(second).waitFor();
    for (const navigate of [false, true]) {
      barrier = Promise.withResolvers();
      const before = await page.evaluate(() => window.abortedSaves);
      await Promise.all([builder(), chord()]);
      if (navigate) {
        await page.getByRole("link", { name: "Sign in", exact: true }).click();
        await page.waitForURL("**/login");
      } else {
        const cancel = page.getByRole("button", { name: "Cancel download" });
        await cancel.waitFor();
        await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
        await library.click();
        await page.locator("[data-header-panel]").waitFor();
        assert.ok(await cancel.evaluate((button) => {
          const header = document.querySelector("header");
          const panel = document.querySelector("[data-header-panel]");
          const rect = button.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const bounds = panel.getBoundingClientRect();
          const overlaps = x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
          return rect.top >= header.getBoundingClientRect().bottom && rect.bottom <= innerHeight &&
            (!overlaps || panel.contains(document.elementFromPoint(x, y)));
        }));
        await page.keyboard.press("Escape");
        await cancel.click();
        await page.getByText("Save cancelled", { exact: true }).waitFor();
      }
      await page.waitForFunction((n) => window.abortedSaves === n + 1, before);
      barrier.resolve();
    }
    assert.equal(downloads.length, 4);
    const items = await page.evaluate(
      () => JSON.parse(localStorage.getItem("velo-history:guest")).items,
    );
    assert.deepEqual(
      items.map((item) => item.id),
      [first, first],
    );
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Passed Single, Recent, shortcuts, bookmarks, clipboard, channel watch, cancellation and deep links at", width);
  }
} finally {
  await browser.close();
}

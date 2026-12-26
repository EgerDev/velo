// Production preview, synthetic guest workspace. Check that each command is
// applied once, including a second Library action on an already mounted queue.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = new URL(checkedUrl(process.argv[2] || "http://127.0.0.1:8081/")).origin;
const browser = await chromium.launch();
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, serviceWorkers: "block" });
    page.setDefaultTimeout(8000);
    const resolved = [];
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.fulfill({ body: "", contentType: "text/javascript" });
      if (url.pathname.startsWith("/_serverFn/")) {
        const id = req.postData()?.match(/video\d{6}/)?.[0];
        if (!id) return route.fulfill({ json: { result: null } });
        resolved.push(id);
        const video = {
          id, title: "Fixture " + id, author: "Test", duration: 10, thumbnail: "/favicon.svg",
          url: "https://www.youtube.com/watch?v=" + id, formats: [], captions: [], presets: [],
        };
        return route.fulfill({ json: { result: [{ id, ok: true, video }] } });
      }
      if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: null });
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, body: "" });
      return route.continue();
    });
    await page.addInitScript(() => {
      const item = { id: "video000001", title: "Favorite", thumbnail: "/favicon.svg",
        url: "https://www.youtube.com/watch?v=video000001", savedAt: 1 };
      localStorage.setItem("velo-collections:v1:guest", JSON.stringify([
        { id: "favorites", name: "Favorites", items: [item], createdAt: 1 },
      ]));
    });
    await page.goto(origin + "/?tab=bulk&batch=video000000");
    const remove = page.getByTitle("Remove from queue", { exact: true });
    await page.getByText("Fixture video000000", { exact: true }).first().waitFor();
    await remove.click();
    await remove.waitFor({ state: "detached" });
    await page.getByRole("tab", { name: "Channels", exact: true }).click();
    await page.getByRole("tab", { name: "Bulk & playlists", exact: true }).click();
    for (let i = 0; i < 2; i++) {
      await page.getByRole("button", { name: /^Library/ }).click();
      await page.getByRole("button", { name: "Lists", exact: true }).click();
      await page.getByRole("button", { name: "Queue to Bulk" }).click();
      await page.getByText("Fixture video000001", { exact: true }).first().waitFor();
      assert.equal(await remove.count(), 1);
      await remove.click();
      await remove.waitFor({ state: "detached" });
    }
    assert.deepEqual(resolved, ["video000000", "video000001", "video000001"]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Removed link stayed removed, both Library commands consumed once at", width);
  }
} finally {
  await browser.close();
}

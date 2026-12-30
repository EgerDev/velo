import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkedUrl } from "./browser-guard.mjs";

const origin = checkedUrl(process.argv[2] || "http://127.0.0.1:8081/");
const browser = await chromium.launch();
try {
  for (const width of [375, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch: width === 375 });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const settings = page.getByRole("button", { name: "Menu", exact: true });
    const photoRequests = [];
    page.on("request", (request) => {
      if (request.url().includes("dusk-landscape")) photoRequests.push(request.url());
    });
    await page.goto(origin);
    await page.locator('html[data-theme="dark"]:not([data-landscape])').waitFor();
    const input = page.getByRole("textbox", { name: "Video link or search YouTube" });
    await input.fill("Costa Rica");
    await settings.click();
    assert.ok(await page.getByRole("radio", { name: "Dusk", exact: true }).isChecked());
    assert.equal(photoRequests.length, 0);
    await page.getByRole("radio", { name: "Dusk Landscape" }).check();
    await page.locator("html[data-landscape]").waitFor();
    assert.equal(await input.inputValue(), "Costa Rica");
    await page.reload();
    await page.locator('html[data-theme="dark"][data-landscape]').waitFor();
    assert.ok(photoRequests.length > 0);
    await settings.click();
    await page.getByRole("radio", { name: "Dusk", exact: true }).check();
    await page.locator("html:not([data-landscape])").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Try a sample" }).click();
    await page.getByRole("button", { name: /4K HDR demo/ }).waitFor();
    await page.getByRole("button", { name: "Hide samples" }).click();

    await page.evaluate(() => {
      localStorage.setItem("velo-preferences:v1", JSON.stringify({ theme: "light", reducedMotion: true }));
    });
    await page.reload();
    await page.locator('html[data-theme="light"][data-motion="reduced"]').waitFor();
    await page.getByText("Sign in", { exact: true }).first().waitFor();
    for (const name of ["Library", "Menu"]) {
      const trigger = page.getByRole("button", { name, exact: true });
      await trigger.click();
      const menu = page.locator(`[id="${await trigger.getAttribute("aria-controls")}"]`);
      await menu.getByText("Loading…", { exact: true }).waitFor({ state: "hidden" });
      const box = await menu.boundingBox();
      // A trigger-width popover fits in the viewport but clips every tab label.
      assert.ok(box && box.width >= 300, `${name} controls are too narrow to read`);
      if (name === "Library") await menu.getByText("Backup", { exact: true }).waitFor();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 720, name);
      if (name === "Menu") {
        for (const [label, content] of [["Defaults", "Smart defaults"], ["Guide", "Chrome / Brave"]]) {
          const section = menu.getByRole("button", { name: label, exact: true });
          await section.click();
          await menu.getByText(content, { exact: true }).waitFor();
          await section.click();
        }
      }
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate((node) => node === document.activeElement));
    }

    // Switching disclosures from the keyboard must leave just one panel open.
    const library = page.getByRole("button", { name: "Library", exact: true });
    await settings.click();
    await page.keyboard.press("Shift+Tab");
    assert.ok(await page.getByRole("link", { name: "Sign in", exact: true }).evaluate((node) => node === document.activeElement));
    await page.keyboard.press("Shift+Tab");
    assert.ok(await library.evaluate((node) => node === document.activeElement));
    await page.locator("[data-header-panel]").waitFor({ state: "detached" });
    await page.keyboard.press("Enter");
    const tabs = page.getByRole("tablist", { name: "Library" });
    await tabs.waitFor();
    assert.equal(await page.locator("[data-header-panel]").count(), 1);
    await page.keyboard.press("Tab");
    await page.keyboard.press("End");
    const backupTab = tabs.getByRole("tab", { name: "Backup", selected: true });
    await backupTab.waitFor();
    assert.ok(await backupTab.evaluate((node) => {
      const tab = node.getBoundingClientRect();
      const row = node.parentElement.getBoundingClientRect();
      return node === document.activeElement && tab.left >= row.left && tab.right <= row.right && tab.height >= 44;
    }));
    await page.keyboard.press("Escape");
    assert.ok(await library.evaluate((node) => node === document.activeElement));

    await settings.click();
    await page.getByRole("button", { name: /^YouTube session/ }).click();
    const session = page.getByRole("region", { name: "YouTube session" });
    assert.ok(await session.evaluate((node) => node === document.activeElement));
    await page.keyboard.press("Tab");
    assert.ok(await session.evaluate((node) => node.contains(document.activeElement)));

    await settings.click();
    const shortcuts = page.getByRole("button", { name: "Keyboard shortcuts" });
    await shortcuts.click();
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await dialog.waitFor();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      assert.ok(await dialog.evaluate((node) => node.contains(document.activeElement) || document.activeElement === document.body));
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await settings.evaluate((node) => node === document.activeElement));

    await page.getByRole("tab", { name: "Transcript" }).click();
    await page.locator('input[accept*=".srt"]').setInputFiles({
      name: "sample.srt",
      mimeType: "text/plain",
      buffer: Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nFirst local cue\n"),
    });
    await page.getByText("First local cue", { exact: true }).first().waitFor();
    assert.equal(await page.locator("#transcript-studio-iframe").count(), 0);
    await page.goto(new URL("/login", origin).href);
    await page.locator('html[data-theme="light"] input[type="email"]').waitFor();
    if (width === 375) {
      const size = await page.locator('input[type="email"]').evaluate((node) => getComputedStyle(node).fontSize);
      assert.ok(parseFloat(size) >= 16, size);
      await page.setViewportSize({ width: 320, height: 720 });
      await page.route("**/api/auth/get-session*", (route) => route.fulfill({ json: {
        user: { id: "fixture", name: "A long display name", email: "person@example.test" },
        session: { id: "test", userId: "fixture" },
      } }));
      await page.goto(origin);
      const account = page.getByRole("button", { name: "Account", exact: true });
      await account.waitFor();
      assert.ok(await account.evaluate((button) =>
        button.getBoundingClientRect().top < document.querySelector("header a").getBoundingClientRect().bottom,
      ));
      await library.click();
      await page.getByRole("button", { name: "Watch Later", exact: true }).waitFor();
      await page.getByRole("button", { name: "Liked Videos", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await account.click();
      await page.getByRole("button", { name: "Sign out", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await account.evaluate((button) => document.activeElement === button));
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Passed release smoke at ${width}px`);
  }
} finally {
  await browser.close();
}

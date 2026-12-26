import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { unzipSync, strFromU8 } from "fflate";
import { JSDOM } from "jsdom";
import { veloExtensionAssets } from "./package-velo-extension.mjs";

test("packaged popup asks the current player, falls back to link time and never invents a time", async (t) => {
  const zip = unzipSync(veloExtensionAssets(process.cwd()).get("extensions/velo-full.zip"));
  const source = (file) => strFromU8(zip["velo-full/" + file]);
  const manifest = JSON.parse(source("manifest.json"));
  const id = "aaaaaaaaaaa";
  const tab = { id: 4, url: "https://www.youtube.com/watch?v=" + id + "&t=1m15s" };
  const options = { runScripts: "outside-only", url: tab.url };
  const { window: page } = new JSDOM('<div id="movie_player"><video></video></div>', options);
  const { window: popup } = new JSDOM(source(manifest.action.default_popup), options);
  t.after(() => { popup.close(); page.close(); });
  const copies = [];
  let receive;
  page.chrome = { runtime: { onMessage: { addListener(fn) { receive = fn; } } } };
  page.eval(source(manifest.content_scripts[0].js[0]));
  popup.chrome = {
    storage: { sync: { get: async () => ({}) } },
    tabs: {
      query: async () => [tab],
      sendMessage: async (target, message) => {
        assert.equal(target, tab.id);
        let response;
        receive(message, {}, (result) => { response = result; });
        return response;
      },
    },
    runtime: { sendMessage: async () => ({ queue: [] }) },
  };
  popup.navigator.clipboard = { writeText: async (value) => copies.push(value) };
  popup.eval(source("popup.js"));
  await setImmediate();
  const button = popup.document.querySelector("#btn-copy-ts-url");
  async function copy() {
    button.click();
    await setImmediate();
  }
  const video = page.document.querySelector("video");
  video.currentTime = 87.9;
  await copy();
  video.currentTime = 0;
  await copy();
  popup.chrome.tabs.sendMessage = async () => { throw new Error("No listener"); };
  await copy();
  tab.url = tab.url.split("&")[0];
  await copy();
  assert.match(button.textContent, /Time unavailable/);
  tab.url = "https://www.youtube.com/watch?v=bbbbbbbbbbb&t=100";
  await copy();
  assert.deepEqual(copies, [87, 0, 75].map((s) => `https://youtu.be/${id}?t=${s}`));
});

async function transcriptPopup(t) {
  const zip = unzipSync(veloExtensionAssets(process.cwd()).get("extensions/velo-full.zip"));
  const source = (file) => strFromU8(zip["velo-full/" + file]);
  const { window } = new JSDOM(source("popup.html"), { runScripts: "outside-only" });
  t.after(() => window.close());
  const tab = { id: 1, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" };
  window.chrome = {
    storage: { sync: { get: async () => ({}) } },
    tabs: { query: async () => [tab] },
    runtime: { sendMessage: async () => ({ queue: [{ id: "aaaaaaaaaaa" }] }) },
  };
  const copies = [];
  window.navigator.clipboard = { writeText: async (value) => copies.push(value) };
  window.eval(source("popup.js"));
  await setImmediate();
  async function click(selector) {
    const button = window.document.querySelector(selector);
    button.click();
    await setImmediate();
    return button.textContent;
  }
  return { window, copies, click };
}

function captions(text) {
  return { ok: true, json: async () => ({ events: [{ tStartMs: 75000, segs: [{ utf8: text }] }] }) };
}

test("packaged popup copies timed chapters and reports clipboard failures", async (t) => {
  const { window, copies, click } = await transcriptPopup(t);
  window.fetch = async () => captions("Start here");
  await click('[data-tab="transcript"]');
  await click('[data-prompt="chapters"]');
  await click("#btn-copy-plain");
  await click("#btn-copy-srt");
  assert.match(copies[0], /1:15 Start here/);
  assert.equal(copies[1], "Start here");
  assert.match(copies[2], /00:01:15,000 --> 00:01:17,000/);
  window.navigator.clipboard.writeText = async () => { throw new Error("Denied"); };
  window.document.execCommand = () => false;
  for (const selector of ['[data-prompt="chapters"]', "#btn-copy-plain", "#btn-copy-srt", "#btn-copy-clean-url", "#btn-copy-queue-urls"]) {
    assert.equal(await click(selector), "Copy failed", selector);
  }
  assert.equal(window.document.querySelectorAll("textarea").length, 0);
});

test("switching videos discards an outstanding caption response and repeated clicks share one request", async (t) => {
  const { window, copies, click } = await transcriptPopup(t);
  const pending = Promise.withResolvers();
  let calls = 0;
  window.fetch = async () => ++calls === 1 ? pending.promise : captions("Second");
  await click('[data-tab="transcript"]');
  await click('[data-tab="transcript"]');
  assert.equal(calls, 1);
  window.document.querySelector("#manual-url-input").value = "https://youtu.be/bbbbbbbbbbb";
  await click("#btn-manual-fetch");
  await click('[data-tab="transcript"]');
  pending.resolve(captions("First"));
  await setImmediate();
  await click("#btn-copy-plain");
  assert.deepEqual(copies, ["Second"]);
});

test("an empty successful caption response falls back to automatic captions", async (t) => {
  const { window, copies, click } = await transcriptPopup(t);
  const kinds = [];
  window.fetch = async (url) => {
    kinds.push(new URL(url).searchParams.get("kind"));
    return kinds.length === 1 ? new Response("") : captions("Automatic");
  };
  await click('[data-tab="transcript"]');
  await click("#btn-copy-plain");
  assert.deepEqual(kinds, [null, "asr"]);
  assert.deepEqual(copies, ["Automatic"]);
});

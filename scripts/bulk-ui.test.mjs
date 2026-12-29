import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useState } from "react";
import ts from "typescript";
import { installTestDom } from "../src/lib/test-dom.ts";
import { calculateQueueStats, createBulkItems, extractYoutubeLinks } from "../src/lib/bulk-download.ts";

// Render the actual form, toolbar and rows without relying on layout in jsdom.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "@/components/virtual-rows") {
      const source = "export const VirtualRows = ({items, renderRow}) => items.map(renderRow)";
      return next("data:text/javascript," + encodeURIComponent(source), context);
    }
    if (name.startsWith("@/")) {
      const url = new URL("../src/" + name.slice(2) + ".ts", import.meta.url);
      return next(existsSync(url) ? url.href : url.href + "x", context);
    }
    if (name === "./button" && context.parentURL.endsWith("/ui/confirm-action.tsx")) return next("./button.tsx", context);
    return next(name, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const compilerOptions = {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
    };
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions }).outputText;
    return { format: "module", source, shortCircuit: true };
  },
});
after(() => hooks.deregister());

async function mount(t) {
  const restore = installTestDom(new JSDOM("<div id='root'></div>", { url: "https://velo.example/" }));
  let root;
  t.after(async () => {
    try {
      if (root) await act(async () => root.unmount());
    } finally {
      restore();
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { BulkView } = await import("../src/components/bulk-view.tsx");
  root = createRoot(document.getElementById("root"));

  function Harness({ items, ...props }) {
    const [inputText, setInputText] = useState("");
    const [showExportMenu, setShowExportMenu] = useState(false);
    return createElement(BulkView, {
      items, stats: calculateQueueStats(items), globalPreset: "1080p", queueOptions: {},
      inputText, setInputText, extracted: extractYoutubeLinks(inputText),
      showExportMenu, setShowExportMenu, ...props,
    });
  }
  return (items, props = {}) => act(async () => root.render(createElement(Harness, { items, ...props })));
}

const button = (text) => [...document.querySelectorAll("button")].find(
  (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === text,
);

test("Bulk explains unrecognized links after blur or paste, and submits corrected links once", async (t) => {
  const render = await mount(t);
  let adds = 0;
  await render([], { handleLoadLinks: () => adds++ });
  const field = document.querySelector("textarea");
  const feedback = document.getElementById(field.getAttribute("aria-describedby"));
  const add = button("Add to Queue");
  const type = (value) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  field.focus();
  await type("bad link");
  assert.equal(field.getAttribute("aria-invalid"), "false");
  assert.equal(add.disabled, true);
  await act(async () => field.blur());
  assert.equal(field.getAttribute("aria-invalid"), "true");
  assert.match(feedback.textContent, /https:\/\/youtu\.be\//);
  await act(async () => button("Clear pasted links").click());
  assert.ok(document.activeElement === field);
  assert.equal(feedback.textContent, "");
  await act(async () => { field.dispatchEvent(new window.Event("paste", { bubbles: true })); });
  await type("still invalid");
  assert.equal(field.getAttribute("aria-invalid"), "true");
  await type("https://youtu.be/jNQXAC9IVRw");
  assert.equal(field.getAttribute("aria-invalid"), "false");
  assert.equal(add.disabled, false);
  await act(async () => {
    for (const repeat of [false, true]) {
      field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, repeat, bubbles: true }));
    }
  });
  assert.equal(adds, 1);
});

test("Export dismisses on Escape before page shortcuts, outside clicks, and focus leaving", async (t) => {
  const render = await mount(t);
  await render(createBulkItems(["jNQXAC9IVRw"]));
  const trigger = button("Export Queue");
  const open = () => act(async () => trigger.click());
  let pageKeys = 0;
  window.addEventListener("keydown", () => pageKeys++);
  await open();
  const panel = document.getElementById(trigger.getAttribute("aria-controls"));
  assert.equal(panel.querySelectorAll("button").length, 7);
  assert.ok(document.activeElement === panel.querySelector("button"));
  const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => { document.activeElement.dispatchEvent(escape); });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(pageKeys, 0);
  assert.ok(document.activeElement === trigger);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  await open();
  await act(async () => document.body.click());
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  await open();
  await act(async () => button("Clear").focus());
  assert.ok(document.activeElement === button("Clear"));
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
});

test("Export fits the toolbar at both edges and flips above a low trigger", async (t) => {
  const render = await mount(t);
  await render(createBulkItems(["jNQXAC9IVRw"]));
  const trigger = button("Export Queue");
  trigger.parentElement.getBoundingClientRect = () => ({ left: 32, right: 288 });
  let rect = { left: 150, top: 285, bottom: 317 };
  trigger.getBoundingClientRect = () => rect;
  window.innerWidth = 320;
  window.innerHeight = 340;
  // jsdom has no top layer or layout. Give the real positioner measured dimensions.
  window.HTMLElement.prototype.showPopover = function () {
    Object.defineProperties(this, {
      scrollHeight: { value: 400 },
      offsetHeight: { get() { return Math.min(402, parseFloat(this.style.maxHeight)); } },
      offsetWidth: { value: 240 },
    });
  };
  await act(async () => trigger.click());
  const panel = document.getElementById(trigger.getAttribute("aria-controls"));
  assert.equal(parseFloat(panel.style.left) + panel.offsetWidth, 288);
  assert.ok(parseFloat(panel.style.top) >= 0);
  assert.ok(parseFloat(panel.style.top) + panel.offsetHeight <= rect.top);
  rect = { left: 32, top: 10, bottom: 42 };
  window.dispatchEvent(new window.Event("resize"));
  assert.equal(parseFloat(panel.style.left), 32);
  assert.ok(parseFloat(panel.style.top) >= rect.bottom);
  assert.ok(parseFloat(panel.style.top) + panel.offsetHeight <= window.innerHeight);
});

test("Bulk puts start or pause first and clear last with retry and completion actions", async (t) => {
  const render = await mount(t);
  const [failed, done] = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ"]);
  failed.status = "failed";
  failed.error = "Try again after reconnecting. " + "x".repeat(500);
  done.status = "completed";
  const labels = () => [...document.querySelectorAll('[aria-label="Queue actions"] button')].map((b) => b.textContent);
  await render([failed]);
  assert.deepEqual(labels(), ["Start Selected Downloads", "Retry (1)", "Retry Lower Quality", "Dry Run", "Export Queue", "Clear"]);
  const rowLink = document.querySelector("button[aria-describedby]");
  assert.equal(document.getElementById(rowLink.getAttribute("aria-describedby")).textContent, failed.error);
  await render([failed, done]);
  assert.deepEqual(labels(), ["Resume Selected", "Retry (1)", "Retry Lower Quality", "Dry Run", "Export Queue", "Clear Done", "Clear"]);
  await render([failed, done], { isProcessing: true });
  assert.deepEqual(labels(), ["Pause now", "Pause after current", "Dry Run", "Export Queue", "Clear Done", "Clear"]);
});

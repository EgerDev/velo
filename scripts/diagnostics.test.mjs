import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import ts from "typescript";

test("Tools can cancel a blocked check and retain every install result despite stale responses", async (t) => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://velo.example/" });
  const { window } = dom;
  const { document, sessionStorage } = window;
  const globals = { window, document, sessionStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const mocks = new Map([
    ["@/lib/lazy-toast", "export const toast = { success(){}, error(){}, info(){} };"],
    ["@/lib/user-proxy", `
      export const listProxyOperations = async () => ({
        canManage: true,
        routes: [{id:"test",priority:1,enabled:true,eligible:true,verdict:"healthy",protocol:"http",
          maskedLabel:window.finished ? "updated route" : "fixture",evidence:[]}],
        history: { items:window.finished ? [{
          id:"item",maskedLabel:"updated history",eventType:"validated",protocol:"http",createdAt:Date.now()
        }] : [], nextCursor:null }
      });
      export const listProxyHistoryPage = async ({data}) => {
        window.filters.push(data);
        return { items:[], nextCursor:null };
      };
      export const startProxyValidationRun = ({data}) => {
        window.started = data.idempotencyKey;
        return window.validation.promise;
      };
      export const cancelProxyValidationRun = async ({data}) => { window.cancelled = data.runId; };
      export const getProxyValidationRun = async ({data}) => {
        window.polls++;
        return {
          runId:data.runId, status:window.restored ? (window.finished ? "completed" : "running") : "cancelled",
          cancelRequested:!window.restored, total:1, completed:window.finished ? 1 : 0, failed:0, done:!!window.finished
        };
      };
      export const addUserProxy = null, clearProxyHistory = null, removeUserProxy = null,
        reorderProxyRoutes = null, resumeProxyValidationRun = null, setProxyRouteEnabled = null,
        testProxyValidation = null;
    `],
    ["@/lib/tool-updates", `
      export const checkToolUpdates = async (input) => {
        if (!input) {
          window.idleStarted.resolve();
          return window.idleResponse.promise;
        }
        const {data} = input;
        const call = window.checks.push(data.force);
        if (call === 2) await window.stale.promise;
        return {
          rows:["youtubei.js","bgutils-js","yt-dlp"].map(id => ({
            id, label:id, current:"1", latest:"2", status:call < 3 ? "behind" : "current"
          })),
          canUpdate:true, busy:call === 2, checkedAt:Date.now()
        };
      };
      export const updateTool = async ({data:{id}}) => {
        window.installs.push(id);
        if (window.installs.length === 1) await window.install.promise;
        return {id, ok:true, needsRestart:id !== "yt-dlp", message:"Updated "+id, log:""};
      };
    `],
  ]);
  // Render the actual UI with simulated server functions. No live checks or installs.
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (mocks.has(name)) return { shortCircuit: true, url: "diagnostics:" + name };
      if (!name.startsWith("@/")) return next(name, context);
      const path = new URL("../src/" + name.slice(2) + ".ts", import.meta.url);
      return next(existsSync(path) ? path.href : path.href + "x", context);
    },
    load(url, context, next) {
      if (url.startsWith("diagnostics:")) {
        return { format: "module", source: mocks.get(url.slice(12)), shortCircuit: true };
      }
      if (!url.endsWith(".tsx")) return next(url, context);
      const source = next(url, { ...context, format: "module" }).source.toString();
      const compilerOptions = {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
      };
      return { format: "module", source: ts.transpileModule(source, { compilerOptions }).outputText, shortCircuit: true };
    },
  });
  let root;
  t.after(async () => {
    await act(async () => root?.unmount());
    hooks.deregister();
    window.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });

  const { createRoot } = await import("react-dom/client");
  const { HomeTools } = await import("../src/components/home-modes.tsx");
  window.install = Promise.withResolvers();
  window.installs = [];
  window.polls = 0;
  window.validation = Promise.withResolvers();
  window.stale = Promise.withResolvers();
  window.filters = [];
  window.checks = [];
  root = createRoot(document.getElementById("root"));
  const { useToolsBadge, TOOLS_CACHE_KEY } = await import("../src/lib/use-tools-badge.ts");
  window.requestIdleCallback = (callback) => { window.idle = callback; return 1; };
  window.cancelIdleCallback = () => {};
  window.idleStarted = Promise.withResolvers();
  window.idleResponse = Promise.withResolvers();
  function App({ open }) {
    const { toolsBehind, setToolsBehind } = useToolsBadge(true);
    window.behind = toolsBehind;
    return createElement(HomeTools, {
      visible: open,
      owner: "test-user",
      onStatus: (check) => setToolsBehind(check.rows.some((row) => row.status === "behind")),
    });
  }
  await act(async () => root.render(createElement(App, { open: false })));
  window.idle();
  await window.idleStarted.promise;
  await act(async () => root.render(createElement(App, { open: true })));
  assert.equal(window.behind, true);
  const click = async (label) => {
    const button = [...document.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
    assert.ok(button && !button.disabled, label);
    await act(async () => button.click());
  };
  assert.deepEqual(window.filters, [], "the initial view already carries one page");
  await click("validated");
  assert.equal(window.filters[0].event, "validated");
  await click("Run all checks");
  assert.ok(window.started);
  await click("Cancel run");
  assert.equal(window.cancelled, window.started);
  await act(async () => window.validation.resolve({ runId: window.started }));
  assert.match(document.body.textContent, /cancelled · checked 0\/1/);

  await click("Check versions");
  await click("Update all (3)");
  assert.equal(window.installs.length, 1);
  await act(async () => root.render(createElement(App, { open: false })));
  await act(async () => window.install.resolve());
  assert.equal(window.installs.length, 3);
  assert.deepEqual(window.checks, [false, true, true]);
  await act(async () => root.render(createElement(App, { open: true })));
  await act(async () => window.stale.resolve());
  await act(async () => window.idleResponse.resolve({ rows: [{status: "behind"}] }));
  assert.equal(window.behind, false);
  assert.equal(window.localStorage.getItem(TOOLS_CACHE_KEY + "-behind"), "0");
  assert.match(document.body.textContent, /3\/3 healthy/);
  assert.match(document.body.textContent, /Restart the server/);
  for (const id of ["youtubei.js", "bgutils-js", "yt-dlp"]) {
    assert.ok(document.body.textContent.includes("Updated " + id));
  }

  // Simulate a full route remount after a batch started in this tab.
  t.mock.timers.enable({ apis: ["setInterval"] });
  window.restored = true;
  const render = (open) => act(async () => root.render(createElement(App, { key:"restored", open })));
  await render(true);
  const testNow = () => [...document.querySelectorAll("button")].find((node) => node.textContent.trim() === "Test now");
  assert.equal(testNow().disabled, true);
  assert.match(document.body.textContent, /running · checked 0\/1/);
  await render(false);
  const before = window.polls;
  await act(async () => t.mock.timers.tick(5_000));
  assert.equal(window.polls, before, "hidden panels should not poll");
  await render(true);
  window.finished = true;
  await act(async () => t.mock.timers.tick(5_000));
  assert.equal(testNow().disabled, false);
  assert.match(document.body.textContent, /updated route/);
  assert.match(document.body.textContent, /updated history/);
});

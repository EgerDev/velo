import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import ts from "typescript";
import { installTestDom } from "../src/lib/test-dom.ts";

// Keep the real React components, Better Auth client and cookie store. Replace
// transport and router context. Better Auth captures fetch at module load.
const stubs = new Map([
  ["@tanstack/react-router", `
    export const Link = () => null, Navigate = () => null;
    export const createFileRoute = () => options => ({ ...options, useSearch: () => ({}) });
    export const useNavigate = () => () => {}, useRouter = () => ({});
  `],
  ["@/lib/auth/use-current-user", `
    export const useCurrentUser = () => window.viewer;
    export const useCurrentUserState = () => ({ user: window.viewer, isPending: false });
  `],
  ["@/lib/lazy-toast", `
    export const toast = { info(m){ window.info = m; }, error(m){ window.error = m; }, success(m){ window.success = m; }, warning(){} };
  `],
  ["@/lib/vault", `
    export const saveVault = async () => window.saveFixture?.() ?? ({count: 1, revision: "original"});
    export const clearVault = ({data}) => window.clearVault(data.revision);
    export const validateVaultSession = () => window.probe();
  `],
  ["@/lib/sign-in-link", "export const getLoginMethods = async () => ({federatedAuthConfigured:true});"],
  ["@/lib/session-isolation", "export const isolateOwnSession = async () => {};"],
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "./use-current-user") name = "@/lib/auth/use-current-user";
    if (stubs.has(name)) return { url: "auth-ui:" + name, shortCircuit: true };
    if (name.startsWith("@/")) {
      const url = new URL("../src/" + name.slice(2) + ".ts", import.meta.url);
      return next(existsSync(url) ? url.href : url.href + "x", context);
    }
    if (context.parentURL?.includes("/src/lib/auth/") && name.startsWith("./") &&
        existsSync(new URL(name + ".ts", context.parentURL))) return next(name + ".ts", context);
    return next(name, context);
  },
  load(url, context, next) {
    if (url.startsWith("auth-ui:")) {
      return { format: "module", source: stubs.get(url.slice(8)), shortCircuit: true };
    }
    if (!url.endsWith(".tsx") && !url.endsWith("/src/lib/auth/client.ts")) return next(url, context);
    const source = readFileSync(new URL(url), "utf8")
      .replaceAll("import.meta.env.DEV", "window.dev")
      .replaceAll("import.meta.env.VITE_AUTH_ENABLED", '"true"');
    const compilerOptions = {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
    };
    return { format: "module", source: ts.transpileModule(source, { compilerOptions }).outputText, shortCircuit: true };
  },
});
const originalFetch = globalThis.fetch;
globalThis.fetch = (...args) => window.transport(...args);
after(() => {
  globalThis.fetch = originalFetch;
  hooks.deregister();
});

async function mount(t, origin = "https://velo.example") {
  const restore = installTestDom(new JSDOM("<div id='root'></div>", { url: origin + "/#before" }));
  window.viewer = { id: "fixture" };
  window.dev = false;
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await act(async () => root.unmount());
    restore();
  });
  return (component, props) => act(async () => root.render(createElement(component, props)));
}

const button = (name) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
const click = (name) => act(async () => button(name).click());
const key = "grok-auth.bearer-token";

test("account button bounds a stalled request, rejects a live cookie and retries successfully", async (t) => {
  const render = await mount(t);
  const { UserButton } = await import("../src/lib/auth/gates.tsx");
  window.sessionStorage.setItem(key, "fixture");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  window.transport = async (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  };
  await render(UserButton);
  await click("Sign out");
  assert.equal(button("Signing out…").disabled, true);
  await act(async () => t.mock.timers.tick(10_000));
  assert.ok(signal.aborted);
  assert.equal(button("Retry sign out").disabled, false);
  assert.match(window.error, /timed out/);
  assert.equal(window.location.hash, "#before");
  let active = true;
  let checks = 0;
  window.transport = async (url, options) => {
    if (String(url).endsWith("/sign-out")) return Response.json({ success: true });
    assert.equal(url, "/api/auth/get-session");
    assert.equal(options.cache, "no-store");
    checks++;
    return Response.json(active ? { user: window.viewer } : null);
  };
  await click("Retry sign out");
  assert.equal(checks, 1);
  assert.equal(window.location.hash, "#before");
  assert.match(window.error, /failed/);
  active = false;
  await click("Retry sign out");
  assert.equal(checks, 2);
  assert.equal(window.sessionStorage.getItem(key), null);
  assert.equal(window.location.hash, "");
});

test("a fresh gate session gives platform guidance instead of retrying sign-out", async (t) => {
  const render = await mount(t);
  const { UserButton } = await import("../src/lib/auth/gates.tsx");
  window.sessionStorage.setItem(key, "fixture");
  let calls = 0;
  window.transport = async (url) => {
    calls++;
    if (String(url).endsWith("/sign-out")) return Response.json({ success: true });
    return Response.json({ user: window.viewer }, { headers: { "x-velo-auth-source": "gate" } });
  };
  await render(UserButton);
  await click("Sign out");
  assert.match(window.info, /Sign out of Grok/);
  assert.equal(window.sessionStorage.getItem(key), null);
  assert.equal(window.location.hash, "#before");
  assert.equal(button("Retry sign out"), undefined);
  await click("Sign out in Grok");
  assert.equal(calls, 2);
});

test("a framed sandbox bearer is removed after the shorter preview bound", async (t) => {
  const render = await mount(t, "https://app.grok-sandbox.com");
  window.dev = true;
  window.parent = {};
  window.sessionStorage.setItem(key, "fixture");
  window.transport = () => new Promise(() => {});
  const { UserButton } = await import("../src/lib/auth/gates.tsx");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await render(UserButton);
  await click("Sign out");
  await act(async () => t.mock.timers.tick(1500));
  assert.equal(window.sessionStorage.getItem(key), null);
  assert.equal(window.location.hash, "");
});

test("built login in a frame offers top-level handoff and no dormant sign-in links", async (t) => {
  const render = await mount(t);
  window.viewer = null;
  window.parent = {};
  const { Route } = await import("../src/routes/login.tsx");
  await render(Route.component);
  assert.ok(document.querySelector('a[href="/login"][target="_blank"][rel~="noopener"]'));
  assert.equal(button("Continue with Google"), undefined);
  assert.ok(button("Sign in with email"));
  assert.doesNotMatch(document.body.textContent, /sign-in link/i);
  window.parent = window;
  await render(Route.component);
  assert.ok(button("Continue with Google"));
  assert.ok(button("Continue with X"));
});

test("a blocked or closed dev popup returns control to the login page", async (t) => {
  const render = await mount(t);
  window.viewer = null;
  window.parent = {};
  window.dev = true;
  const { Route } = await import("../src/routes/login.tsx");
  await render(Route.component);
  window.open = () => null;
  await click("Continue with Google");
  assert.match(document.querySelector('[role="alert"]').textContent, /Pop-up blocked/);
  let poll;
  window.setInterval = (fn) => { poll = fn; return 1; };
  window.open = () => ({ closed: true });
  await click("Continue with X");
  await act(async () => poll());
  assert.match(document.querySelector('[role="alert"]').textContent, /Sign-in cancelled/);
  assert.equal(button("Continue with X").disabled, false);
});

test("replacement invalidates health and late probes, offline clear remains retryable", async (t) => {
  const render = await mount(t);
  const { CookieImport } = await import("../src/components/cookie-import.tsx");
  const { cookiesForDownload } = await import("../src/lib/cookie-store.ts");
  window.confirm = () => true;
  const save = (id) => render(CookieImport, {
    initialOpen: true,
    pendingImport: {
      id, source: "fixture",
      text: "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture-" + id,
    },
  });
  const healthy = { probed: true, probe: "live", count: 1, latencyMs: 2 };
  window.probe = async () => healthy;
  await save(1);
  await click("Health");
  await click("Check now");
  assert.match(document.body.textContent, /Round-trip 2ms/);
  await save(2);
  assert.match(document.body.textContent, /Imported, unchecked/);
  assert.doesNotMatch(document.body.textContent, /Round-trip|verified for/i);
  const old = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  window.probe = () => old.promise;
  await click("Check now");
  await save(3);
  window.probe = () => fresh.promise;
  await click("Check now");
  await act(async () => old.resolve(healthy));
  assert.equal(button("Checking…").disabled, true);
  assert.doesNotMatch(document.body.textContent, /Round-trip/);
  await act(async () => fresh.resolve({ ...healthy, latencyMs: 7 }));
  assert.match(document.body.textContent, /Round-trip 7ms/);
  assert.match(cookiesForDownload(true), /fixture-3/);
  window.clearVault = async () => { throw new Error("offline"); };
  await click("Clear Session");
  assert.equal(cookiesForDownload(true), "");
  assert.match(document.querySelector('[role="alert"]').textContent, /vault may still contain/);
  assert.doesNotMatch(document.body.textContent, /Round-trip/);
  window.clearVault = async () => ({ ok: true });
  await click("Retry clear");
  assert.equal(button("Retry clear"), undefined);
  assert.match(document.body.textContent, /Session cleared/);
});


test("a delayed clear asks before deleting another tab's import and never clears a third revision", async (t) => {
  const render = await mount(t);
  const { CookieImport } = await import("../src/components/cookie-import.tsx");
  const { cookiesForDownload, useCookieStore } = await import("../src/lib/cookie-store.ts");
  useCookieStore.getState().setRaw(".youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture-1");
  await render(CookieImport, { initialOpen: true, initialRevision: "first" });
  const requests = [];
  let remote = "first";
  window.clearVault = async (revision) => {
    requests.push(revision);
    if (requests.length === 1) throw new Error("offline");
    if (revision !== remote) return { ok: false, revision: remote };
    remote = null;
    return { ok: true };
  };
  await click("Clear Session");
  remote = "second";
  let prompts = 0;
  window.confirm = () => { prompts++; return false; };
  await click("Retry clear");
  assert.equal(prompts, 1);
  assert.equal(remote, "second");
  assert.equal(cookiesForDownload(true), "");
  window.confirm = () => { remote = "third"; return true; };
  await click("Retry clear");
  assert.deepEqual(requests, ["first", "first", "first", "second"]);
  assert.equal(remote, "third");
  assert.match(document.body.textContent, /newer session is still in the vault/);
  window.confirm = () => true;
  await click("Retry clear");
  assert.equal(remote, null);
});

test("pasting during a pending replacement cannot unlock Clear Session", async (t) => {
  const render = await mount(t);
  const { CookieImport } = await import("../src/components/cookie-import.tsx");
  const { useCookieStore } = await import("../src/lib/cookie-store.ts");
  const text = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture";
  useCookieStore.getState().setRaw(text);
  const held = Promise.withResolvers();
  let confirmations = 0;
  window.confirm = () => ++confirmations === 1;
  window.saveFixture = () => held.promise;
  await render(CookieImport, {
    initialOpen: true, initialRevision: "old", pendingImport: { id: 1, source: "fixture", text },
  });
  assert.equal(button("Clear Session").disabled, true);
  const event = new window.Event("paste", { cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  await act(async () => { window.dispatchEvent(event); });
  assert.ok(event.defaultPrevented);
  assert.equal(button("Clear Session").disabled, true);
  assert.equal(confirmations, 1);
  await act(async () => held.resolve({ count: 1, revision: "new" }));
  assert.equal(button("Clear Session").disabled, false);
});

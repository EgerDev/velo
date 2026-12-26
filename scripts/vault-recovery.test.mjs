import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import ts from "typescript";
import { decryptCookies, encryptCookies } from "../src/lib/vault-crypto.ts";

test("an unreadable vault can be replaced after explicit confirmation", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(
    await readFile(new URL("../migrations/0002_youtube_vault.sql", import.meta.url), "utf8"),
  );
  const previousKey = process.env.VELO_VAULT_KEY;
  t.after(() => {
    if (previousKey === undefined) delete process.env.VELO_VAULT_KEY;
    else process.env.VELO_VAULT_KEY = previousKey;
  });
  process.env.VELO_VAULT_KEY = "fixture-old-key";
  const oldJar = encryptCookies("old credentials");
  await db.query("insert into youtube_vault (user_id, cookies) values ('test-user', $1)", [oldJar]);
  process.env.VELO_VAULT_KEY = "fixture-new-key";

  // Keep Vite's aliases and the server function boundary local to this test.
  const stubs = new Map([
    [
      "@/lib/auth/use-current-user",
      `export const useCurrentUserState = () => ({ user: { id: 'test-user' }, isPending: false });`,
    ],
    ["@/lib/auth/middleware", "export const authMiddleware = {};"],
    ["@/lib/ipv4-bind.server", "export const fetchDirectIpv4 = async () => { throw new Error('offline'); };"],
    ["@/lib/db", "export const getSql = () => globalThis.testVaultSql;"],
    [
      "@tanstack/react-start",
      `export function createServerFn() {
      let validate;
      return {
        middleware() { return this; },
        validator(fn) { validate = fn; return this; },
        handler(fn) { return ({ data } = {}) => fn({ context: { userId: 'test-user' }, data: validate?.(data) }); },
      };
    }`,
    ],
  ]);
  globalThis.testVaultSql = async (parts, ...params) => {
    const query = parts.reduce((sql, part, i) => (i === 0 ? part : `${sql}$${i}${part}`), "");
    return (await db.query(query, params)).rows;
  };
  t.after(() => delete globalThis.testVaultSql);

  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (stubs.has(specifier)) return { url: `vault-test:${specifier}`, shortCircuit: true };
      if (specifier.startsWith("@/")) {
        const href = new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url);
        return nextResolve(existsSync(href) ? href.href : `${href.href}x`, context);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("vault-test:")) {
        return {
          format: "module",
          source: stubs.get(url.slice("vault-test:".length)),
          shortCircuit: true,
        };
      }
      if (url.endsWith(".tsx")) {
        const source = nextLoad(url, { ...context, format: "module" }).source.toString();
        return {
          format: "module",
          source: ts.transpileModule(source, {
            compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
          }).outputText,
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());

  const { window } = new JSDOM("<div id='root'></div>", { url: "https://velo.example" });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: window.localStorage,
    configurable: true,
  });
  const { createRoot } = await import("react-dom/client");
  const { LazyCookieImport } = await import("../src/components/cookie-import-loader.tsx");
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const key of ["window", "document", "localStorage", "IS_REACT_ACT_ENVIRONMENT"])
      delete globalThis[key];
  });

  async function waitFor(predicate) {
    for (let i = 0; i < 100; i += 1) {
      if (await predicate()) return;
      await act(async () => setTimeout(10));
    }
    assert.fail("Timed out waiting for the vault recovery flow");
  }

  const button = (text) =>
    [...document.querySelectorAll("button")].find((node) => node.textContent.trim() === text);
  const storedCookies = async () =>
    (await db.query("select cookies from youtube_vault where user_id = 'test-user'")).rows[0]
      .cookies;
  const newJar =
    "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture-fresh\n";
  let confirmCount = 0;
  window.confirm = () => ++confirmCount === 2;
  async function sendExport() {
    await act(async () =>
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: window.location.origin,
          data: { source: "velo-extension", type: "velo-youtube-cookies", netscape: newJar },
        }),
      ),
    );
  }

  await act(async () => root.render(createElement(LazyCookieImport, { revealSignal: 1 })));
  await sendExport();
  await waitFor(() => button("Retry"));
  assert.equal(confirmCount, 0);
  assert.ok(
    button("Open importer"),
    "A failed read should offer a way to import fresh credentials",
  );
  await act(async () => button("Open importer").click());
  await waitFor(() => document.body.textContent.includes("Import cancelled"));
  assert.equal(await storedCookies(), oldJar);

  await sendExport();
  await waitFor(async () => (await storedCookies()) !== oldJar);
  await waitFor(() => document.body.textContent.includes("Saved 1 cookies"));
  assert.equal(confirmCount, 2);
  assert.match(decryptCookies(await storedCookies()), /fixture-fresh/);

  // A second tab can replace the row between a failed clear and its retry.
  // Even a byte-identical re-import is a new revision with its own consent.
  const { loadVault, saveVault, clearVault, validateVaultSession } = await import("../src/lib/vault.ts");
  const first = await loadVault();
  const second = await saveVault({ data: { cookies: newJar, replaceExisting: true } });
  assert.notEqual(first.revision, second.revision);
  const stale = { data: { revision: first.revision } };
  assert.equal((await validateVaultSession(stale)).probed, false);
  assert.deepEqual(await clearVault(stale), { ok: false, revision: second.revision });
  assert.equal((await loadVault()).revision, second.revision);
  const confirmed = { data: { revision: second.revision } };
  assert.deepEqual(await clearVault(confirmed), { ok: true });
  assert.equal(await loadVault(), null);
  assert.deepEqual(await clearVault(confirmed), { ok: true });
});

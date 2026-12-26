import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import ts from "typescript";

// Mount the real React controllers. Only the network boundary, auth identity,
// notifications and the presentation-only transcript view are replaced.
async function mount(t) {
  const stubs = new Map([
    [
      "@/lib/auth/use-current-user",
      "export const useCurrentUserState = () => ({user:{id:window.viewer},isPending:false});",
    ],
    [
      "@/lib/lazy-toast",
      "export const toast = {success(message){ window.lastSuccess = message; }, error(){}, warning(){}, info(){}};",
    ],
    [
      "@/lib/vault",
      `
      export const loadVault = async () => window.viewer === "A" ? null : { cookies: window.jar("B") };
      export const saveVault = () => new Promise(resolve => { window.release = () => resolve({count:1}); });
      export const clearVault = async () => {};
      export const validateVaultSession = () => new Promise(resolve => {
        window.probe = () => resolve({probed:true,probe:"live",latencyMs:5,count:1});
      });
    `,
    ],
    [
      "@/lib/resolve-video",
      `
      export const resolveVideo = async ({data,signal}) => window.metadata ? window.metadata(data,signal) : ({
        id:data.url.slice(-11), captions:["en","de"].map(lang => ({vssId:lang,languageCode:lang,languageName:lang,translatable:true}))
      });
      export const fetchTranscript = async ({data,signal}) => window.captions ? window.captions(data,signal) : ({
        cues:[{id:0,start:0,end:2,startFormatted:"0:00",endFormatted:"0:02",text:data.vssId+" synthetic@example.test"}]
      });
    `,
    ],
    [
      "@/components/transcript-view",
      "export function TranscriptView(props) { window.view = props; return window.reader(props); }",
    ],
    [
      "@/components/virtual-rows",
      "export const VirtualRows = ({items,renderRow}) => items.length ? renderRow(items[0],0) : null;",
    ],
  ]);
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (stubs.has(name)) return { url: "workspace:" + name, shortCircuit: true };
      if (name.startsWith("@/")) {
        const path = new URL("../src/" + name.slice(2) + ".ts", import.meta.url);
        return next(existsSync(path) ? path.href : path.href + "x", context);
      }
      if (
        name.startsWith(".") &&
        context.parentURL &&
        existsSync(new URL(name + ".tsx", context.parentURL))
      )
        return next(name + ".tsx", context);
      return next(name, context);
    },
    load(url, context, next) {
      if (url.startsWith("workspace:")) {
        return {
          format: "module",
          source: stubs.get(url.slice("workspace:".length)),
          shortCircuit: true,
        };
      }
      if (!url.endsWith(".tsx")) return next(url, context);
      const source = next(url, { ...context, format: "module" }).source.toString();
      const compilerOptions = {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      };
      return {
        format: "module",
        source: ts.transpileModule(source, { compilerOptions }).outputText,
        shortCircuit: true,
      };
    },
  });
  const { window } = new JSDOM("<div id='host'></div>", { url: "https://velo.example/?lang=de" });
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("host"));
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    hooks.deregister();
    for (const key of ["window", "document", "IS_REACT_ACT_ENVIRONMENT"]) delete globalThis[key];
  });
  return root;
}

test("a held import for A cannot replace B's loaded session after the panel remounts", async (t) => {
  const root = await mount(t);
  const { LazyCookieImport } = await import("../src/components/cookie-import-loader.tsx");
  const { cookiesForDownload } = await import("../src/lib/cookie-store.ts");
  window.jar = (id) =>
    "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tfixture-" + id + "\n";
  const render = () =>
    act(async () => root.render(createElement(LazyCookieImport, { revealSignal: 1 })));
  window.viewer = "A";
  await render();
  await act(async () => {
    window.dispatchEvent(
      new window.MessageEvent("message", {
        origin: window.location.origin,
        data: { source: "velo-extension", type: "velo-youtube-cookies", netscape: window.jar("A") },
      }),
    );
  });
  assert.equal(typeof window.release, "function");
  window.viewer = "B";
  await render();
  assert.match(cookiesForDownload(true), /fixture-B/);
  await act(async () => window.release());
  assert.match(cookiesForDownload(true), /fixture-B/);
  const click = (label) =>
    act(async () => {
      const button = [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === label,
      );
      button.click();
    });
  await click("Health");
  await click("Check now");
  assert.equal(typeof window.probe, "function");
  window.viewer = "C";
  await render();
  await act(async () => window.probe());
  assert.equal(window.lastSuccess, undefined);
});

test("language intent belongs to the initial lookup and bilingual redaction undoes both tracks", async (t) => {
  const root = await mount(t);
  const { TranscriptReader } = await import("../src/components/transcript-reader.tsx");
  window.reader = (props) => createElement(TranscriptReader, props);
  const { TranscriptStudio } = await import("../src/components/transcript-studio.tsx");
  await act(async () =>
    root.render(
      createElement(TranscriptStudio, {
        initialUrl: "https://youtu.be/aaaaaaaaaaa",
        preferredLang: "de",
      }),
    ),
  );
  assert.equal(window.view.selectedLanguage, "de");
  await act(async () => window.view.loadVideoTranscript("https://youtu.be/bbbbbbbbbbb"));
  assert.equal(window.view.selectedLanguage, "en");
  await act(async () => window.view.handleSecondaryLanguageChange("de"));
  const text = () => window.view.activeCues[0].text;
  const before = text();
  assert.equal(before.split("synthetic@example.test").length, 3);
  await act(async () => document.querySelector('[title="Edit cue text"]').click());
  assert.ok(document.querySelector('input[aria-label="Edit cue text"]'));
  await act(async () => {
    assert.equal(window.view.applyRedaction({ emails: true }), 2);
  });
  assert.equal(document.querySelector('input[aria-label="Edit cue text"]'), null);
  assert.equal(text(), "en [REDACTED]\nde [REDACTED]");
  await act(async () => window.view.undoEdits());
  assert.equal(text(), before);
});

test("saving a note after a remote tag edit preserves both changes", async (t) => {
  const root = await mount(t);
  const { HistoryList } = await import("../src/components/history-list.tsx");
  const {
    useHistoryStore,
    readPersistedShelf,
    writePersistedShelf,
    reconcilePersistedShelf,
    shelfStorageKey,
  } = await import("../src/lib/history-store.ts");
  const owner = "u:metadata";
  useHistoryStore.getState().adoptOwner(owner);
  useHistoryStore.getState().record({
    id: "aaaaaaaaaaa",
    title: "Demo",
    author: "A",
    thumbnail: "https://velo.example/image.png",
    duration: 30,
    url: "https://youtu.be/aaaaaaaaaaa",
    lastItag: 18,
    lastExt: "mp4",
    lastPreset: "Quick",
    note: "old note",
    tags: ["old"],
  });
  await act(async () => root.render(createElement(HistoryList)));
  await act(async () => document.querySelector('[aria-label="Edit note and tags"]').click());
  const note = document.querySelector('[aria-label="History item note"]');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(note, "new note");
    note.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  const shelf = readPersistedShelf(owner);
  writePersistedShelf(owner, { ...shelf, items: [{ ...shelf.items[0], tags: ["remote"] }] });
  await act(async () => reconcilePersistedShelf(shelfStorageKey(owner)));
  await act(async () =>
    note.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })),
  );
  const saved = readPersistedShelf(owner).items[0];
  assert.equal(saved.note, "new note");
  assert.deepEqual(saved.tags, ["remote"]);
});

test("history edits and selective restore use the same owner lock and reject delayed writes on switch", async (t) => {
  await mount(t);
  const { useHistoryStore, isolateBrowserSession, shelfStorageKey, readPersistedShelf } =
    await import("../src/lib/history-store.ts");
  const { createWorkspaceBackup, FULL_BACKUP_SCOPE, restoreWorkspace } =
    await import("../src/lib/workspace-backup.ts");
  const owner = "u:locked";
  isolateBrowserSession(owner);
  const { record, updateMeta } = useHistoryStore.getState();
  record({ id: "a", title: "demo", lastItag: 18, lastPreset: "Quick", lastExt: "mp4" });
  const held = [];
  Object.defineProperty(window.navigator, "locks", {
    value: {
      request(name, task) {
        assert.equal(name, shelfStorageKey(owner));
        return new Promise((resolve) => held.push(() => resolve(task())));
      },
    },
  });
  const restore = restoreWorkspace(createWorkspaceBackup({ history: [] }), FULL_BACKUP_SCOPE);
  const edit = updateMeta("a", { note: "late" });
  assert.equal(held.length, 2);
  held.shift()();
  await restore;
  assert.equal(readPersistedShelf(owner).items.length, 0);
  isolateBrowserSession("guest");
  held.shift()();
  assert.equal(await edit, false);
  assert.equal(readPersistedShelf(owner).items.length, 0);
});

test("changing source or language clears previous cues, exclusions and undo before export", async (t) => {
  const root = await mount(t);
  window.reader = () => null;
  const { TranscriptStudio } = await import("../src/components/transcript-studio.tsx");
  await act(async () => root.render(createElement(TranscriptStudio, { initialUrl: "aaaaaaaaaaa" })));
  await act(async () => window.view.editCueText(0, "private edit"));
  await act(async () => window.view.toggleDeleteCue(0));
  const pending = Promise.withResolvers();
  window.captions = () => pending.promise;
  await act(async () => { void window.view.loadVideoTranscript("bbbbbbbbbbb"); });
  assert.equal(window.view.video.id, "bbbbbbbbbbb");
  assert.deepEqual(window.view.activeCues, []);
  assert.deepEqual(window.view.originalCues, []);
  assert.equal(window.view.canUndoEdits, false);
  window.view.downloadTranscriptFile("zip"); // must be a no-op without ready captions
  const cue = { id: 0, text: "safe", start: 0, end: 2 };
  await act(async () => pending.resolve({ cues: [cue] }));
  await act(async () => window.view.editCueText(0, "second edit"));
  assert.equal(window.view.canUndoEdits, true);
  window.captions = async () => { throw new Error("offline"); };
  await act(async () => window.view.handleLanguageChange("de"));
  assert.equal(window.view.error, "offline");
  assert.equal(window.view.canUndoEdits, false);
  await act(async () => window.view.undoEdits());
  assert.deepEqual(window.view.activeCues, []);
  window.captions = async () => ({ cues: [{ ...cue, text: "retry" }] });
  await act(async () => window.view.handleLanguageChange("de"));
  assert.equal(window.view.activeCues[0].text, "retry");
});

test("unmount aborts metadata and translation without starting a stale caption request", async (t) => {
  const root = await mount(t);
  window.reader = () => null;
  const { TranscriptStudio } = await import("../src/components/transcript-studio.tsx");
  const metadata = Promise.withResolvers();
  let signal;
  let requests = 0;
  window.metadata = (_, request) => { signal = request; return metadata.promise; };
  window.captions = async () => { requests++; return { cues: [] }; };
  const mountStudio = () => act(async () => root.render(createElement(TranscriptStudio, { initialUrl: "aaaaaaaaaaa" })));
  await mountStudio();
  await act(async () => root.render(null));
  await act(async () => metadata.resolve({id: "aaaaaaaaaaa", captions: [{ vssId: "en", languageCode: "en" }]}));
  assert.equal(requests, 0);
  assert.equal(signal.aborted, true);
  window.metadata = null;
  await mountStudio();
  const translation = Promise.withResolvers();
  window.captions = (data, request) => { requests++; signal = request; return translation.promise; };
  await act(async () => window.view.handleTranslateChange("fr"));
  await act(async () => root.render(null));
  await act(async () => translation.reject(new Error("unavailable")));
  assert.equal(requests, 2);
  assert.equal(signal.aborted, true);
});

test("Single cannot export a previous track while its replacement is pending or failed", async (t) => {
  const root = await mount(t);
  const { TranscriptViewer } = await import("../src/components/transcript-viewer.tsx");
  const en = { languageCode: "en", vssId: ".en", languageName: "English", kind: "manual" };
  const fr = { languageCode: "fr", vssId: ".fr", languageName: "French", kind: "manual" };
  const held = Promise.withResolvers();
  const result = (track) => ({
    ...track, videoId: "aaaaaaaaaaa", cues: [{ id: 1, start: 0, end: 1, text: track.languageName + " words" }],
    totalWords: 2, readingMinutes: 1,
  });
  window.captions = async ({ vssId }) => vssId === ".en" ? result(en) : held.promise;
  await act(async () => root.render(createElement(TranscriptViewer, {
    videoId: "aaaaaaaaaaa", videoTitle: "Viewer", captions: [en, fr],
  })));
  const download = () => document.querySelector('[title="Download TXT"]');
  assert.match(document.body.textContent, /English words/);
  assert.equal(download().matches(":disabled"), false);
  await act(async () => {
    const select = document.querySelector('select[aria-label="Caption language"]');
    select.value = "fr:.fr";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.equal(download().matches(":disabled"), true);
  await act(async () => held.reject(new Error("offline")));
  assert.match(document.body.textContent, /offline/);
  assert.equal(download().matches(":disabled"), true);
  window.captions = async () => result(fr);
  await act(async () => [...document.querySelectorAll("button")].find(b => b.textContent === "Retry captions").click());
  assert.match(document.body.textContent, /French words/);
  assert.equal(download().matches(":disabled"), false);
});

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { beginBuilderSave, saveMediaBlob } from "./builder-save.ts";

const clicks: string[] = [];

function installWindow(picker: ((...args: unknown[]) => Promise<unknown>) | undefined) {
  const anchor = {
    click() {
      clicks.push("click");
    },
    remove() {},
  };
  const documentStub = {
    createElement: () => anchor,
    body: { appendChild() {} },
  };
  const windowStub = {
    showSaveFilePicker: picker,
    document: documentStub,
    location: { hostname: "localhost" },
    setTimeout: (fn: () => void, ms?: number) => {
      const handle = globalThis.setTimeout(fn, ms);
      handle.unref?.();
      return handle;
    },
    parent: undefined as unknown,
  };
  windowStub.parent = windowStub;
  (globalThis as { window?: unknown }).window = windowStub;
  (globalThis as { document?: unknown }).document = documentStub;
}

after(() => {
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
});

function media(): Blob {
  const bytes = new Uint8Array(2048);
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4);
  return new Blob([bytes], { type: "video/mp4" });
}

test("cancelling the save picker does not click a download link", async () => {
  clicks.length = 0;
  installWindow(() => Promise.reject(new DOMException("The user aborted a request.", "AbortError")));
  const pending = beginBuilderSave("clip.mp4");
  await assert.rejects(saveMediaBlob(media(), "clip.mp4", pending), { name: "AbortError" });
  assert.deepEqual(clicks, []);
});

test("a missing picker still saves through a download link", async () => {
  clicks.length = 0;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  try {
    installWindow(undefined);
    const pending = beginBuilderSave("clip.mp4");
    assert.equal(await saveMediaBlob(media(), "clip.mp4", pending), "download");
    assert.deepEqual(clicks, ["click"]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("a picker that is unavailable falls back to a download link", async () => {
  clicks.length = 0;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  try {
    installWindow(() => Promise.reject(new Error("picker missing")));
    const pending = beginBuilderSave("clip.mp4");
    assert.equal(await saveMediaBlob(media(), "clip.mp4", pending), "download");
    assert.deepEqual(clicks, ["click"]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

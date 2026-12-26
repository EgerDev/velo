import { isCommitting } from "./home-actions.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { beginBuilderSave, saveMediaBlob } from "./builder-save.ts";

const clicks: string[] = [];
const installed = new WeakSet<TestContext>();

function installWindow(
  t: TestContext,
  picker: ((...args: unknown[]) => Promise<unknown>) | undefined,
) {
  if (!installed.has(t))
    for (const key of ["window", "document"] as const) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      t.after(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
  installed.add(t);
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function media(): Blob {
  const bytes = new Uint8Array(2048);
  bytes.set([0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 4);
  return new Blob([bytes], { type: "video/mp4" });
}

test("cancelling the save picker does not click a download link", async (t) => {
  clicks.length = 0;
  installWindow(t, () =>
    Promise.reject(new DOMException("The user aborted a request.", "AbortError")),
  );
  const pending = beginBuilderSave("clip.mp4");
  await assert.rejects(saveMediaBlob(media(), "clip.mp4", pending), { name: "AbortError" });
  assert.deepEqual(clicks, []);
});

test("a missing picker still saves through a download link", async (t) => {
  clicks.length = 0;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  try {
    installWindow(t, undefined);
    const pending = beginBuilderSave("clip.mp4");
    assert.equal(await saveMediaBlob(media(), "clip.mp4", pending), "download");
    assert.deepEqual(clicks, ["click"]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("a picker that is unavailable falls back to a download link", async (t) => {
  clicks.length = 0;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  try {
    installWindow(t, () => Promise.reject(new Error("picker missing")));
    const pending = beginBuilderSave("clip.mp4");
    assert.equal(await saveMediaBlob(media(), "clip.mp4", pending), "download");
    assert.deepEqual(clicks, ["click"]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("a late picker cannot start a write after cancellation", async (t) => {
  const { writePendingSave } = await import("./builder-save.ts");
  const calls: string[] = [];
  const choose = deferred<unknown>();
  installWindow(t, () => choose.promise);
  const pending = beginBuilderSave("clip.mp4");
  const controller = new AbortController();
  const result = writePendingSave(pending, media(), controller.signal);
  controller.abort();
  choose.resolve({
    createWritable: () => ({
      write() {
        calls.push("write");
      },
      close() {
        calls.push("close");
      },
      abort() {
        calls.push("abort");
      },
    }),
  });
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(calls, ["abort"]);
});

test("stop between write and close discards the swap instead of committing", async (t) => {
  const controller = new AbortController();
  const calls: string[] = [];
  installWindow(t, async () => ({
    createWritable: () => ({
      write() {
        calls.push("write");
        controller.abort();
      },
      close() {
        calls.push("close");
      },
      abort() {
        calls.push("abort");
      },
    }),
  }));
  const pending = beginBuilderSave("clip.mp4");
  await assert.rejects(saveMediaBlob(media(), "clip.mp4", pending, undefined, controller.signal), {
    name: "AbortError",
  });
  assert.deepEqual(calls, ["write", "abort"]);
  assert.equal(pending.outcome, undefined);
});

test("destination open, write and close errors never trigger transport retries", async (t) => {
  const { saveViaBuilderThenHybrid } = await import("./save-escalate.ts");
  const { shouldEscalateSave } = await import("./download-error.ts");
  for (const phase of ["open", "write", "close"]) {
    clicks.length = 0;
    let retries = 0;
    const fail = (at: string) => {
      if (phase === at) throw new Error("disk full");
    };
    installWindow(t, async () => ({
      createWritable: () => {
        fail("open");
        return {
          write() {
            fail("write");
          },
          close() {
            fail("close");
          },
        };
      },
    }));
    const pending = beginBuilderSave("clip.mp4");
    await assert.rejects(
      saveViaBuilderThenHybrid({
        runBuilder: () => saveMediaBlob(media(), "clip.mp4", pending),
        runHybrid: async () => {
          retries++;
          return "download" as const;
        },
      }),
      (err: unknown) => {
        assert.equal(shouldEscalateSave(err), false);
        assert.match(String(err), /write to the location/);
        return true;
      },
    );
    assert.equal(retries, 0);
    assert.deepEqual(clicks, []);
    assert.equal(pending.outcome, undefined);
  }
});

test("a changed container needs approval before a browser handoff, never writes the old destination", async (t) => {
  for (const approved of [false, true]) {
    clicks.length = 0;
    const calls: string[] = [];
    installWindow(t, async () => ({
      createWritable: () => ({
        write() {
          calls.push("write");
        },
        close() {
          calls.push("close");
        },
        abort() {
          calls.push("abort");
        },
      }),
    }));
    window.confirm = () => approved;
    const pending = beginBuilderSave("clip.mp4");
    const save = saveMediaBlob(media(), "clip.mkv", pending);
    if (approved) assert.equal(await save, "download");
    else await assert.rejects(save, { name: "AbortError" });
    assert.deepEqual(calls, ["abort"]);
    assert.equal(pending.outcome, approved ? "handed-off" : undefined);
    assert.equal(clicks.length, Number(approved));
  }
});

test("closing the destination is a commit boundary until the writer settles", async (t) => {
  const closing = deferred<void>();
  const finish = deferred<void>();
  installWindow(t, async () => ({
    createWritable: () => ({
      write() {},
      close() {
        closing.resolve();
        return finish.promise;
      },
    }),
  }));
  const pending = beginBuilderSave("clip.mp4");
  const run = Object.assign(new AbortController(), { pending });
  const saving = saveMediaBlob(media(), "clip.mp4", pending, undefined, run.signal);
  assert.equal(isCommitting(run), false);
  await closing.promise;
  assert.equal(isCommitting(run), true);
  finish.resolve();
  assert.equal(await saving, "picker");
  assert.equal(pending.outcome, "saved");
});

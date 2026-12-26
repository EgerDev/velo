import { installTestDom } from "./test-dom.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { useKeyboardShortcuts } from "./use-keyboard-shortcuts.ts";

test("useKeyboardShortcuts: hook is exported as a function", () => {
  assert.equal(typeof useKeyboardShortcuts, "function");
});

test("useKeyboardShortcuts: Escape already claimed by a popover does not fire onClear", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><button id=trigger></button>", { pretendToBeVisual: true });
  const restore = installTestDom(dom);
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");

    let cleared = 0;
    const handlers = { onClear: () => void cleared++ };
    function Harness() {
      useKeyboardShortcuts(handlers);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await React.act(async () => {
      root.render(React.createElement(Harness));
    });

    const trigger = document.getElementById("trigger")!;
    const escape = () => new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    trigger.dispatchEvent(escape());
    assert.equal(cleared, 1);

    const claim = (event: Event) => event.preventDefault();
    document.addEventListener("keydown", claim);
    trigger.dispatchEvent(escape());
    document.removeEventListener("keydown", claim);
    assert.equal(cleared, 1);

    await React.act(async () => root.unmount());
  } finally {
    restore();
  }
});

test("useKeyboardShortcuts: Cmd+K is left to the command palette", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><button id=trigger></button>", { pretendToBeVisual: true });
  const restore = installTestDom(dom);
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");

    let focused = 0;
    const handlers = { onFocusSearch: () => void focused++ };
    function Harness() {
      useKeyboardShortcuts(handlers);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await React.act(async () => {
      root.render(React.createElement(Harness));
    });

    const trigger = document.getElementById("trigger")!;
    const cmdK = () =>
      new dom.window.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });

    trigger.dispatchEvent(cmdK());
    assert.equal(focused, 0);

    await React.act(async () => root.unmount());
  } finally {
    restore();
  }
});

test("useKeyboardShortcuts: single-key shortcuts are ignored inside a focused <select>", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    "<!doctype html><button id=trigger></button><select id=pick><option>1080p</option><option>720p</option></select>",
    { pretendToBeVisual: true },
  );
  const restore = installTestDom(dom);
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");

    const switched: string[] = [];
    let focused = 0;
    const handlers = {
      onSwitchMode: (mode: string) => void switched.push(mode),
      onFocusSearch: () => void focused++,
    };
    function Harness() {
      useKeyboardShortcuts(handlers);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await React.act(async () => {
      root.render(React.createElement(Harness));
    });

    const key = (k: string) => new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });

    document.getElementById("trigger")!.dispatchEvent(key("1"));
    assert.deepEqual(switched, ["single"]);

    const select = document.getElementById("pick")!;
    const one = key("1");
    select.dispatchEvent(one);
    assert.deepEqual(switched, ["single"]);
    assert.equal(one.defaultPrevented, false);
    select.dispatchEvent(key("/"));
    assert.equal(focused, 0);

    await React.act(async () => root.unmount());
  } finally {
    restore();
  }
});

test("save shortcut ignores text entry, panels, dialogs and key repeat", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<button>Save</button><textarea></textarea><input><div contenteditable="true"><span></span></div>');
  const restore = installTestDom(dom);
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    let calls = 0;
    function Harness() {
      useKeyboardShortcuts({ onDownload: () => { calls++; } });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await React.act(async () => root.render(React.createElement(Harness)));
    const chord = (selector: string, repeat = false) => document.querySelector(selector)!.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, repeat, bubbles: true, cancelable: true }),
    );
    for (const selector of ["input", "span", "textarea"]) assert.equal(chord(selector), true);
    assert.equal(chord("button", true), true);
    document.body.insertAdjacentHTML("beforeend", '<div role="dialog"></div>');
    assert.equal(chord("button"), true);
    document.querySelector('[role="dialog"]')!.remove();
    document.body.insertAdjacentHTML("beforeend", "<div data-header-panel></div>");
    assert.equal(chord("button"), true);
    document.querySelector("[data-header-panel]")!.remove();
    assert.equal(calls, 0);
    assert.equal(chord("button"), false);
    assert.equal(calls, 1);
    await React.act(async () => root.unmount());
  } finally {
    restore();
  }
});

test("media subtab shortcuts respect modifiers, editors and overlays and restore all DOM flags", async () => {
  const { JSDOM } = await import("jsdom");
  const globals = () => ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map(
    (key) => Object.getOwnPropertyDescriptor(globalThis, key),
  );
  const before = globals();
  const dom = new JSDOM('<button>Focus</button><div contenteditable="true"><span></span></div>');
  const restore = installTestDom(dom);
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const tabs: string[] = [];
    function Harness() {
      useKeyboardShortcuts({ onSelectTab: (tab) => tabs.push(tab) });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await React.act(async () => root.render(React.createElement(Harness)));
    const press = (key: string, init: KeyboardEventInit = {}, selector = "button") =>
      document.querySelector(selector)!.dispatchEvent(new dom.window.KeyboardEvent(
        "keydown", { key, bubbles: true, cancelable: true, ...init },
      ));
    press("v");
    press("A");
    press("t");
    press("a", { metaKey: true });
    press("a", { repeat: true });
    press("a", { isComposing: true });
    press("a", {}, "span");
    document.body.insertAdjacentHTML("beforeend", "<div data-header-panel></div>");
    press("a");
    assert.deepEqual(tabs, ["video", "audio", "transcript"]);
    await React.act(async () => root.unmount());
  } finally {
    restore();
  }
  assert.deepEqual(globals(), before);
});

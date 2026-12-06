import assert from "node:assert/strict";
import test from "node:test";
import {
  installPreviewHostBridge,
  PREVIEW_BRIDGE_CHANNEL,
  PREVIEW_BRIDGE_VERSION,
} from "./preview-host-bridge.ts";

type ParentWindow = {
  messages: Array<{ data: unknown; targetOrigin: string }>;
  postMessage: (data: unknown, targetOrigin: string) => void;
};

type BrowserGlobals = {
  window: unknown;
  document: unknown;
  location: unknown;
  PopStateEvent: unknown;
};

function installBrowserGlobals(dom: { window: Window }, parent: ParentWindow): BrowserGlobals {
  Object.defineProperty(dom.window, "parent", { value: parent, configurable: true });
  const previous: BrowserGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    PopStateEvent: globalThis.PopStateEvent,
  };
  for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    PopStateEvent: (dom.window as unknown as { PopStateEvent: unknown }).PopStateEvent,
  })) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  return previous;
}

function restoreBrowserGlobals(previous: BrowserGlobals) {
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete globals[name];
    else Object.defineProperty(globalThis, name, { value, configurable: true });
  }
}

function envelope(type: string, extra: Record<string, unknown> = {}) {
  return {
    channel: PREVIEW_BRIDGE_CHANNEL,
    version: PREVIEW_BRIDGE_VERSION,
    type,
    ...extra,
  };
}

async function createBridgeHarness() {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><title>Guest</title>", {
    url: "https://velo.grok.me/",
    referrer: "https://grok.com/chat",
    pretendToBeVisual: true,
  });
  const parent: ParentWindow = {
    messages: [],
    postMessage(data, targetOrigin) {
      this.messages.push({ data, targetOrigin });
    },
  };
  const previous = installBrowserGlobals(dom, parent);
  const navigations: string[] = [];
  const historyMoves: number[] = [];
  const originalHistoryGo = dom.window.history.go.bind(dom.window.history);
  dom.window.history.go = ((delta?: number) => {
    historyMoves.push(delta ?? 0);
  }) as History["go"];
  const dispose = installPreviewHostBridge({
    navigate: (path) => navigations.push(path),
    getRoutePaths: () => ["/", "/login"],
  });
  const dispatch = (
    data: unknown,
    options: { origin?: string; source?: unknown } = {},
  ) => {
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", {
        data,
        origin: options.origin ?? "https://grok.com",
        source: (options.source ?? parent) as MessageEventSource,
      }),
    );
  };
  let cleaned = false;
  const disposeAll = () => {
    if (cleaned) return;
    cleaned = true;
    dispose();
    dom.window.history.go = originalHistoryGo;
    restoreBrowserGlobals(previous);
    dom.window.close();
  };
  return { dom, parent, navigations, historyMoves, dispatch, disposeAll };
}

test("preview bridge accepts valid hello, navigate, and history messages", async () => {
  const harness = await createBridgeHarness();
  try {
    assert.deepEqual(
      harness.parent.messages.map(({ data }) => (data as { type: string }).type),
      ["location", "routes", "ready"],
    );
    assert.deepEqual(
      harness.parent.messages.map(({ targetOrigin }) => targetOrigin),
      ["https://grok.com", "https://grok.com", "https://grok.com"],
    );

    const beforeHello = harness.parent.messages.length;
    harness.dispatch(envelope("hello"));
    assert.deepEqual(
      harness.parent.messages.slice(beforeHello).map(({ data }) => (data as { type: string }).type),
      ["location", "routes", "ready"],
    );

    harness.dispatch(envelope("navigate", { path: "/login?next=%2F#account" }));
    await Promise.resolve();
    assert.deepEqual(harness.navigations, ["/login?next=%2F#account"]);
    assert.equal(
      (harness.parent.messages.at(-1)?.data as { type?: string } | undefined)?.type,
      "location",
    );

    harness.dispatch(envelope("history", { delta: -1 }));
    assert.deepEqual(harness.historyMoves, []);
    harness.dispatch(envelope("history", { delta: 1 }));
    assert.deepEqual(harness.historyMoves, [1]);
  } finally {
    harness.disposeAll();
  }
});

test("preview bridge rejects malformed messages and untrusted senders", async () => {
  const harness = await createBridgeHarness();
  try {
    const messageCount = harness.parent.messages.length;
    harness.dispatch(
      Object.assign([], {
        channel: PREVIEW_BRIDGE_CHANNEL,
        version: PREVIEW_BRIDGE_VERSION,
        type: "hello",
      }),
    );
    harness.dispatch({ channel: "wrong-channel", version: 1, type: "hello" });
    harness.dispatch({ channel: PREVIEW_BRIDGE_CHANNEL, version: 2, type: "hello" });
    harness.dispatch({ channel: PREVIEW_BRIDGE_CHANNEL, version: 1, type: "" });
    harness.dispatch({ channel: PREVIEW_BRIDGE_CHANNEL, version: 1, type: 7 });
    assert.equal(harness.parent.messages.length, messageCount);

    harness.dispatch(envelope("hello"), { origin: "https://evil.example" });
    harness.dispatch(envelope("hello"), { source: harness.dom.window });
    assert.equal(harness.parent.messages.length, messageCount);

    harness.dispatch(envelope("navigate", { path: "" }));
    harness.dispatch(envelope("navigate", { path: 42 }));
    harness.dispatch(envelope("navigate", { path: "//evil.example/path" }));
    harness.dispatch(envelope("navigate", { path: "/ok\\..\\evil" }));
    await Promise.resolve();
    assert.deepEqual(harness.navigations, []);

    harness.dispatch(envelope("history", { delta: 0 }));
    harness.dispatch(envelope("history", { delta: 2 }));
    harness.dispatch(envelope("history", { delta: "-1" }));
    assert.deepEqual(harness.historyMoves, []);
  } finally {
    harness.disposeAll();
  }
});

test("preview bridge dispose removes the listener and restores history patching", async () => {
  const harness = await createBridgeHarness();
  try {
    harness.disposeAll();
    const before = harness.parent.messages.length;
    harness.dispatch(envelope("hello"));
    assert.equal(harness.parent.messages.length, before);
  } finally {
    // disposeAll is idempotent for the global cleanup paths exercised here.
    harness.disposeAll();
  }
});

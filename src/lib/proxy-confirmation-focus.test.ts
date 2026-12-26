import { installTestDom } from "./test-dom.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { restoreFocusAfterCancel } from "./proxy-confirmation-focus.ts";

test("keyboard cancellation restores focus to the Remove route trigger", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    "<!doctype html><button id=remove>Remove route</button><button id=keep>Keep route</button>",
    { pretendToBeVisual: true },
  );
  const restore = installTestDom(dom);
  try {
    const remove = document.getElementById("remove") as HTMLButtonElement;
    const keep = document.getElementById("keep") as HTMLButtonElement;
    remove.focus();
    keep.focus();
    assert.equal(document.activeElement, keep);

    keep.addEventListener("keydown", (event) => {
      if (event.key === "Enter") restoreFocusAfterCancel(remove, (callback) => callback());
    });
    keep.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(document.activeElement, remove);
  } finally {
    restore();
  }
});

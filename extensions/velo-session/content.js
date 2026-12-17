chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "velo-inject-session") return undefined;
  if (message.origin !== window.location.origin) {
    sendResponse({ ok: false, error: "origin-mismatch" });
    return true;
  }
  window.postMessage(
    {
      source: "velo-extension",
      type: "velo-youtube-cookies",
      netscape: message.netscape,
      header: message.header,
      count: message.count,
    },
    message.origin,
  );
  sendResponse({ ok: true });
  return true;
});

import { DEFAULT_VELO_ORIGIN, hostPatternOf, injectVeloSessionMessage, originOf, pickVeloTab } from "./target.mjs";

const statusEl = document.getElementById("status");
const originEl = document.getElementById("origin");

function setStatus(text) {
  statusEl.textContent = text;
}

async function loadOriginField() {
  originEl.value = await configuredOrigin();
}

originEl.addEventListener("change", async () => {
  const origin = originOf(originEl.value);
  if (!origin) {
    originEl.value = await configuredOrigin();
    setStatus("Use a full http or https address.");
    return;
  }
  await chrome.storage.sync.set({ veloServerUrl: origin });
  originEl.value = origin;
  setStatus(`Sends only to ${origin}.`);
});

async function extract() {
  const response = await chrome.runtime.sendMessage({ type: "extract-session" });
  if (!response?.ok) throw new Error(response?.error || "Could not extract session.");
  return response.session;
}

async function configuredOrigin() {
  try {
    const stored = await chrome.storage.sync.get("veloServerUrl");
    return originOf(stored.veloServerUrl) || DEFAULT_VELO_ORIGIN;
  } catch {
    return DEFAULT_VELO_ORIGIN;
  }
}

async function ensureOriginAccess(origin) {
  const pattern = hostPatternOf(origin);
  if (!pattern || !chrome.scripting?.executeScript || !chrome.permissions?.request) return;
  if (chrome.permissions.contains && await chrome.permissions.contains({ origins: [pattern] })) return;
  const granted = await chrome.permissions.request({ origins: [pattern] });
  if (!granted) throw new Error(`Allow access to ${origin}, then click Send again.`);
}

async function sendToVelo(netscape, origin) {
  const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tabs = await chrome.tabs.query({});
  const target = pickVeloTab(tabs, origin, focused?.id);
  if (!target?.id) throw new Error(`Open ${origin} first, then click Send.`);
  const payload = { type: "velo-inject-session", origin, netscape };
  if (chrome.scripting?.executeScript) {
    let frames;
    try {
      frames = await chrome.scripting.executeScript({
        target: { tabId: target.id },
        func: injectVeloSessionMessage,
        args: [payload],
      });
    } catch {
      throw new Error(`Allow access to ${origin}, then click Send again.`);
    }
    const result = frames?.find((frame) => frame.result)?.result;
    if (!result?.ok) throw new Error(`The open Velo tab at ${origin} refused the session.`);
    return origin;
  }
  const response = await chrome.tabs.sendMessage(target.id, payload);
  if (response?.ok === false) throw new Error(`The open Velo tab at ${origin} refused the session.`);
  return origin;
}

void loadOriginField();

document.getElementById("send").addEventListener("click", async () => {
  try {
    const origin = await configuredOrigin();
    await ensureOriginAccess(origin);
    setStatus("Extracting…");
    const session = await extract();
    await sendToVelo(session.netscape, origin);
    setStatus(`Sent ${session.count} tokens to ${origin}.`);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Send failed.");
  }
});

document.getElementById("har").addEventListener("click", async () => {
  setStatus("Capturing live YouTube traffic…");
  try {
    const response = await chrome.runtime.sendMessage({ type: "capture-har" });
    if (!response?.ok) throw new Error(response?.error || "Capture failed.");
    await navigator.clipboard.writeText(response.har);
    const url = `data:application/json;charset=utf-8,${encodeURIComponent(response.har)}`;
    await chrome.downloads.download({ url, filename: "youtube-session.har", saveAs: true });
    try {
      await sendToVelo(`Cookie: ${response.header}`, await configuredOrigin());
    } catch {
      /* Velo tab optional for HAR download */
    }
    setStatus(`Captured ${response.count} tokens. HAR copied and downloaded.`);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "HAR capture failed.");
  }
});

document.getElementById("copy").addEventListener("click", async () => {
  setStatus("Extracting…");
  try {
    const session = await extract();
    await navigator.clipboard.writeText(session.netscape);
    setStatus(`Copied ${session.count} tokens. Paste them in Velo.`);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Copy failed.");
  }
});

document.getElementById("download").addEventListener("click", async () => {
  setStatus("Extracting…");
  try {
    const session = await extract();
    const url = `data:text/plain;charset=utf-8,${encodeURIComponent(session.netscape)}`;
    await chrome.downloads.download({ url, filename: "youtube-cookies.txt", saveAs: true });
    setStatus(`Downloading ${session.count} tokens.`);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Download failed.");
  }
});

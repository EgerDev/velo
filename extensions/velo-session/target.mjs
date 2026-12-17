/** Default when the popup has no saved address. Local dev server. */
export const DEFAULT_VELO_ORIGIN = "http://127.0.0.1:8080";

/** Origin of an http(s) address, or null when it is not one. */
export function originOf(raw) {
  try {
    const url = new URL(String(raw || ""));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Optional host-permission match pattern for one exact origin. */
export function hostPatternOf(raw) {
  const origin = originOf(raw);
  if (!origin) return null;
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

/**
 * Executed inside the intended Velo tab. Keep this self-contained: extension
 * `scripting.executeScript` serializes the function, so it cannot close over
 * module values. The exact origin check happens in the recipient process —
 * never only in the popup — before cookies enter the page.
 */
export function injectVeloSessionMessage(payload) {
  if (
    typeof window === "undefined" ||
    !payload ||
    payload.origin !== window.location.origin
  ) {
    return { ok: false, error: "origin-mismatch" };
  }
  window.postMessage(
    {
      source: "velo-extension",
      type: "velo-youtube-cookies",
      netscape: payload.netscape,
      header: payload.header,
      count: payload.count,
    },
    payload.origin,
  );
  return { ok: true };
}

/**
 * One tab whose origin is exactly `origin`. The focused window's active tab
 * wins; otherwise the most recently used match. Title is ignored.
 */
export function pickVeloTab(tabs, origin, focusedId) {
  const matches = (tabs || []).filter((tab) => tab?.id && originOf(tab.url) === origin);
  const focused = matches.find((tab) => tab.id === focusedId);
  if (focused) return focused;
  matches.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return matches[0] || null;
}

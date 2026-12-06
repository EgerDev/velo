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

export function isSandboxHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "grok-sandbox.com" || host.endsWith(".grok-sandbox.com");
}

// Only Vite's dev server serves /auth/popup. In built frames, hand off to
// the normal top-level login page before starting a provider redirect.
export function oauthMode(hostname: string, framed: boolean, popupAvailable: boolean) {
  if (popupAvailable && (framed || isSandboxHost(hostname))) return "popup";
  return framed ? "new-tab" : "redirect";
}

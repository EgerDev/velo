export type ClientDiagnostics = {
  collectedAt: string;
  online: boolean;
  webAssembly: boolean;
  sharedArrayBuffer: boolean;
  crossOriginIsolated: boolean;
  indexedDb: boolean;
  fileSystemAccess: boolean;
  clipboard: boolean;
  notifications: boolean;
  mediaSource: boolean;
  webCodecs: boolean;
  persistedStorage: boolean;
  storageUsageMb: number | null;
  storageQuotaMb: number | null;
  hardwareConcurrency: number | null;
  platform: string;
};

/**
 * Inspect browser media/storage capabilities for local troubleshooting.
 * Never reads cookies, tokens, history URLs, or personal identifiers.
 */
export async function collectClientDiagnostics(): Promise<ClientDiagnostics> {
  const hasWindow = typeof window !== "undefined";
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  let persistedStorage = false;
  let storageUsageMb: number | null = null;
  let storageQuotaMb: number | null = null;

  try {
    if (nav?.storage?.persisted) persistedStorage = await nav.storage.persisted();
    if (nav?.storage?.estimate) {
      const est = await nav.storage.estimate();
      if (typeof est.usage === "number") storageUsageMb = Math.round((est.usage / 1_048_576) * 10) / 10;
      if (typeof est.quota === "number") storageQuotaMb = Math.round((est.quota / 1_048_576) * 10) / 10;
    }
  } catch {
    // storage API unavailable
  }

  return {
    collectedAt: new Date().toISOString(),
    online: nav ? nav.onLine !== false : true,
    webAssembly: typeof WebAssembly === "object",
    sharedArrayBuffer: typeof SharedArrayBuffer === "function",
    crossOriginIsolated: hasWindow ? Boolean(window.crossOriginIsolated) : false,
    indexedDb: typeof indexedDB !== "undefined",
    fileSystemAccess: hasWindow ? "showSaveFilePicker" in window : false,
    clipboard: Boolean(nav?.clipboard),
    notifications: typeof Notification !== "undefined",
    mediaSource: typeof MediaSource !== "undefined",
    webCodecs: hasWindow ? "VideoDecoder" in window : false,
    persistedStorage,
    storageUsageMb,
    storageQuotaMb,
    hardwareConcurrency: typeof nav?.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    platform: nav?.platform || "unknown",
  };
}

/** Produce a sanitized diagnostic JSON string safe for sharing in bug reports. */
export function formatSanitizedDiagnosticsReport(diag: ClientDiagnostics): string {
  return JSON.stringify(
    {
      app: "Velo",
      note: "Sanitized client capability report (no cookies, URLs, or personal data included).",
      capabilities: diag,
    },
    null,
    2,
  );
}

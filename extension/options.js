// Velo Chrome Extension - Options Page Controller

document.addEventListener("DOMContentLoaded", async () => {
  const form = document.getElementById("settings-form");
  const serverInput = document.getElementById("velo-server-url");
  const presetSelect = document.getElementById("default-preset");
  const langSelect = document.getElementById("default-lang");
  const statusAlert = document.getElementById("status-alert");
  const pingAlert = document.getElementById("ping-alert");
  const btnTestConnection = document.getElementById("btn-test-connection");
  const btnResetDefaults = document.getElementById("btn-reset-defaults");

  // Load existing settings
  const { settings } = await chrome.storage.sync.get("settings");
  if (settings) {
    if (settings.veloServerUrl) serverInput.value = settings.veloServerUrl;
    if (settings.defaultPreset) presetSelect.value = settings.defaultPreset;
    if (settings.defaultLang) langSelect.value = settings.defaultLang;
  } else {
    serverInput.value = "http://127.0.0.1:8080";
  }

  // Save on submit
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    let rawUrl = serverInput.value.trim().replace(/\/$/, "");
    if (rawUrl && !rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
      rawUrl = "http://" + rawUrl;
    }

    try {
      const parsed = new URL(rawUrl);
      // Only the bare "localhost" host needs the 127.0.0.1 rewrite (some setups
      // don't resolve it). A substring replace would mangle a *.localhost dev
      // host (velo.localhost -> velo.127.0.0.1, an unresolvable name).
      if (parsed.hostname === "localhost") {
        parsed.hostname = "127.0.0.1";
        rawUrl = parsed.toString().replace(/\/$/, "");
      }
    } catch {
      rawUrl = "http://127.0.0.1:8080";
    }
    serverInput.value = rawUrl;

    const { settings: current } = await chrome.storage.sync.get("settings");
    const updated = {
      ...(current || {}),
      veloServerUrl: rawUrl,
      defaultPreset: presetSelect.value,
      defaultLang: langSelect.value,
    };

    await chrome.storage.sync.set({ settings: updated });
    statusAlert.style.display = "block";
    setTimeout(() => {
      statusAlert.style.display = "none";
    }, 2500);
  });

  btnTestConnection?.addEventListener("click", async () => {
    const base = (serverInput.value.trim() || "http://127.0.0.1:8080").replace(/\/$/, "");
    pingAlert.style.display = "block";
    pingAlert.textContent = `Checking ${base}…`;
    const started = performance.now();
    try {
      const res = await fetch(`${base}/`, { method: "GET", cache: "no-store" });
      const ms = Math.round(performance.now() - started);
      pingAlert.textContent = res.ok
        ? `✓ Reachable (${res.status}) in ${ms} ms.`
        : `⚠ Responded with HTTP ${res.status} (${ms} ms).`;
    } catch (err) {
      pingAlert.textContent = `✗ Could not reach ${base} (${err?.message || "offline"}).`;
    }
  });

  btnResetDefaults?.addEventListener("click", async () => {
    serverInput.value = "http://127.0.0.1:8080";
    presetSelect.value = "1080p";
    langSelect.value = "en";
    await chrome.storage.sync.set({
      settings: { veloServerUrl: "http://127.0.0.1:8080", defaultPreset: "1080p", defaultLang: "en" },
    });
    statusAlert.textContent = "✓ Reset to defaults.";
    statusAlert.style.display = "block";
    setTimeout(() => {
      statusAlert.style.display = "none";
      statusAlert.textContent = "✓ Preferences saved successfully!";
    }, 2200);
  });
});

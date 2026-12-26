// Velo Chrome Extension - YouTube Content Script

(function () {
  "use strict";

  const VELO_BUTTON_CLASS = "velo-yt-action-btn";
  const VELO_SHORTS_CLASS = "velo-shorts-action-btn";
  const VELO_THUMBNAIL_CLASS = "velo-thumb-queue-btn";

  function isVideoId(id) {
    return typeof id === "string" && /^[a-zA-Z0-9_-]{11}$/.test(id) && id !== "videoseries";
  }

  function mapPreset(raw) {
    const key = String(raw || "1080p").toLowerCase();
    if (key === "4k" || key === "uhd" || key === "2160p") return "uhd";
    if (key === "720p" || key === "hd") return "hd";
    if (key === "audio") return "audio";
    return "fullhd";
  }

  function extractVideoId(url = window.location.href) {
    try {
      const u = new URL(url);
      if (u.searchParams.has("v")) {
        const id = u.searchParams.get("v");
        return isVideoId(id) ? id : null;
      }
      for (const prefix of ["/shorts/", "/embed/", "/live/"]) {
        if (u.pathname.startsWith(prefix)) {
          const id = u.pathname.split("/")[2]?.split("?")[0] || null;
          return isVideoId(id) ? id : null;
        }
      }
      if (u.hostname === "youtu.be") {
        const id = u.pathname.slice(1).split("?")[0] || null;
        return isVideoId(id) ? id : null;
      }
    } catch {
      const match = url.match(/(?:v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      return match && isVideoId(match[1]) ? match[1] : null;
    }
    return null;
  }

  // The popup can read a time without requesting the scripting permission.
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type !== "VELO_PLAYBACK_TIME") return;
    const id = extractVideoId();
    const player = window.location.pathname.startsWith("/shorts/")
      ? document.querySelector("ytd-reel-video-renderer[is-active] video")
      : document.querySelector("#movie_player video, video.html5-main-video");
    const seconds = player?.currentTime;
    reply({
      id,
      seconds: id === message.id && !player?.closest(".ad-showing") &&
        Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null,
    });
  });

  // 1. Show Toast inside YouTube
  function showToast(message, icon = "⚡") {
    let container = document.getElementById("velo-yt-toast-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "velo-yt-toast-container";
      document.body.appendChild(container);
    }

    const toast = document.createElement("div");
    toast.className = "velo-yt-toast";
    toast.innerHTML = `<span class="velo-toast-icon">${icon}</span> <span>${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add("velo-toast-fade");
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  /**
   * Run a handler that talks to the extension, surfacing the one failure a user
   * will actually hit: after Velo updates or reloads, every content script
   * already injected into an open tab is orphaned and every `chrome.*` call
   * rejects with "Extension context invalidated". Unguarded, the buttons just
   * go dead with no feedback at all.
   */
  function withExtensionContext(handler) {
    return async (event) => {
      try {
        await handler(event);
      } catch (err) {
        if (String(err?.message || err).includes("Extension context invalidated")) {
          showToast("Velo was updated — reload this page.", "⚠️");
        } else {
          showToast("Velo could not complete that action.", "⚠️");
        }
      }
    };
  }

  const VELO_TAB_URLS = [
    "http://127.0.0.1/*",
    "http://localhost/*",
    "https://*.grok-sandbox.com/*",
    "https://*.grok.com/*",
    "https://grok.me/*",
    "https://*.grok.me/*",
  ];

  async function resolveVeloServerUrl(fallback) {
    try {
      const tabs = await chrome.tabs.query({ url: VELO_TAB_URLS });
      const titled = tabs.find((tab) => {
        const title = (tab.title || "").trim();
        return title === "Velo" || title.startsWith("Velo ");
      });
      if (titled?.url) return new URL(titled.url).origin;
    } catch {
      /* no matching tab */
    }
    return fallback || "http://127.0.0.1:8080";
  }

  /** Live Velo tab origin if one is open, else the configured default. */
  async function veloSettings() {
    const { settings } = await chrome.storage.sync.get("settings");
    return {
      origin: await resolveVeloServerUrl(settings?.veloServerUrl || "http://127.0.0.1:8080"),
      preset: mapPreset(settings?.defaultPreset),
      lang: settings?.defaultLang || "en",
    };
  }

  function videoHref(origin, videoId, extra = {}) {
    const params = new URLSearchParams({
      v: videoId,
      preset: extra.preset || "fullhd",
      lang: extra.lang || "en",
      ...extra,
    });
    return `${origin}/?${params}`;
  }

  // 2. Inject Velo Buttons Under Standard Video Player
  function injectPlayerButtons() {
    const videoId = extractVideoId();
    if (!videoId || window.location.pathname.startsWith("/shorts/")) return;

    // Check if already injected for this exact video
    const existing = document.querySelector(`.${VELO_BUTTON_CLASS}`);
    if (existing && existing.getAttribute("data-video-id") === videoId) return;
    if (existing) existing.remove();

    const targetBar =
      document.querySelector("#top-level-buttons-computed") ||
      document.querySelector("ytd-watch-metadata #actions") ||
      document.querySelector("#menu-container") ||
      document.querySelector("ytm-slim-video-action-bar-renderer") ||
      document.querySelector(".slim-video-action-bar-actions") ||
      document.querySelector("ytmusic-player-bar") ||
      document.querySelector("#right-controls");

    if (!targetBar) return;

    const btnGroup = document.createElement("div");
    btnGroup.className = `${VELO_BUTTON_CLASS} velo-action-group`;
    btnGroup.setAttribute("data-video-id", videoId);

    // 1. Velo Download Button
    const downloadBtn = document.createElement("button");
    downloadBtn.className = "velo-pill-btn velo-primary";
    downloadBtn.innerHTML = `
      <svg class="velo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
        <polyline points="7 10 12 15 17 10"/>
        <line x1="12" y1="15" x2="12" y2="3"/>
      </svg>
      <span>Velo 1080p</span>
    `;
    downloadBtn.onclick = withExtensionContext(async () => {
      const s = await veloSettings();
      window.open(videoHref(s.origin, videoId, { preset: s.preset, lang: s.lang, auto: "1" }), "_blank");
    });

    // 2. Velo Transcript Button
    const transcriptBtn = document.createElement("button");
    transcriptBtn.className = "velo-pill-btn velo-secondary";
    transcriptBtn.innerHTML = `
      <svg class="velo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
        <line x1="16" y1="13" x2="8" y2="13"/>
        <line x1="16" y1="17" x2="8" y2="17"/>
        <polyline points="10 9 9 9 8 9"/>
      </svg>
      <span>Transcript AI</span>
    `;
    transcriptBtn.onclick = withExtensionContext(async () => {
      const s = await veloSettings();
      window.open(videoHref(s.origin, videoId, { preset: s.preset, lang: s.lang, tab: "transcript" }), "_blank");
    });

    // 3. Velo Queue Button
    const queueBtn = document.createElement("button");
    queueBtn.className = "velo-pill-btn velo-ghost";
    queueBtn.title = "Save to Velo Download Queue";
    queueBtn.innerHTML = `
      <svg class="velo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="12" y1="5" x2="12" y2="19"/>
        <line x1="5" y1="12" x2="19" y2="12"/>
      </svg>
      <span>Queue</span>
    `;
    queueBtn.onclick = withExtensionContext(async () => {
      const title = document.querySelector("h1.ytd-watch-metadata")?.textContent?.trim() || document.title.replace(" - YouTube", "");
      const author = document.querySelector("#channel-name")?.textContent?.trim() || "";
      const res = await chrome.runtime.sendMessage({
        type: "QUEUE_ADD",
        item: {
          id: videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title,
          author,
          addedAt: Date.now(),
        },
      });
      // Only claim success when the background actually stored it.
      if (res?.ok) showToast("Added to Velo Download Queue!", "📑");
      else showToast(res?.error ? `Couldn’t queue: ${res.error}` : "Couldn’t add to the queue.", "⚠️");
    });

    btnGroup.appendChild(downloadBtn);
    btnGroup.appendChild(transcriptBtn);
    btnGroup.appendChild(queueBtn);
    targetBar.appendChild(btnGroup);
  }

  // 3. Inject Floating Button on YouTube Shorts
  function injectShortsButton() {
    if (!window.location.pathname.startsWith("/shorts/")) return;
    const videoId = extractVideoId();
    if (!videoId) return;

    const existing = document.querySelector(`.${VELO_SHORTS_CLASS}`);
    if (existing && existing.getAttribute("data-shorts-id") === videoId) return;
    if (existing) existing.remove();

    const shortsContainer = document.querySelector("ytd-shorts #actions") || document.body;
    if (!shortsContainer) return;

    const shortsBtn = document.createElement("button");
    shortsBtn.className = `${VELO_SHORTS_CLASS} velo-shorts-floating-btn`;
    shortsBtn.setAttribute("data-shorts-id", videoId);
    shortsBtn.title = "Download Short in 1080p Full HD";
    shortsBtn.innerHTML = `
      <div class="velo-shorts-inner">
        <svg class="velo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
        </svg>
        <span>Velo Short</span>
      </div>
    `;
    shortsBtn.onclick = withExtensionContext(async () => {
      const s = await veloSettings();
      window.open(videoHref(s.origin, videoId, { preset: s.preset, lang: s.lang, auto: "1" }), "_blank");
    });

    shortsContainer.appendChild(shortsBtn);
  }

  // 4. Inject Queue Buttons on Video Thumbnails
  function injectThumbnailBadges() {
    const thumbnails = document.querySelectorAll(
      "ytd-thumbnail:not([data-velo-injected]), ytd-playlist-video-renderer:not([data-velo-injected]), ytd-playlist-panel-video-renderer:not([data-velo-injected])",
    );
    thumbnails.forEach((thumb) => {
      const link = thumb.querySelector("a#thumbnail, a#video-title, a.yt-simple-endpoint");
      if (!link) return;

      const videoId = extractVideoId(link.href);
      if (!videoId) return;
      thumb.setAttribute("data-velo-injected", "true");

      const badge = document.createElement("button");
      badge.className = VELO_THUMBNAIL_CLASS;
      badge.title = "Add video to Velo queue";
      badge.innerHTML = `+ Velo`;
      badge.onclick = withExtensionContext(async (e) => {
        e.preventDefault();
        e.stopPropagation();

        const currentLink = thumb.querySelector("a#thumbnail");
        const currentId = extractVideoId(currentLink?.href) || videoId;
        const titleElem = thumb.closest("ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer")?.querySelector("#video-title");
        const title = titleElem?.textContent?.trim() || `Video ${currentId}`;

        const res = await chrome.runtime.sendMessage({
          type: "QUEUE_ADD",
          item: {
            id: currentId,
            url: `https://www.youtube.com/watch?v=${currentId}`,
            title,
            addedAt: Date.now(),
          },
        });
        if (res?.ok) showToast("Added to Velo Queue!", "📑");
        else showToast(res?.error ? `Couldn’t queue: ${res.error}` : "Couldn’t add to the queue.", "⚠️");
      });

      thumb.appendChild(badge);
    });
  }

  // 5. Lifecycle Watcher for YouTube SPA Navigations (Debounced for 60fps performance)
  function initObserver() {
    let debounceTimer;
    const observer = new MutationObserver(() => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        injectPlayerButtons();
        injectShortsButton();
        injectThumbnailBadges();
      }, 250);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    window.addEventListener("yt-navigate-finish", () => {
      setTimeout(() => {
        injectPlayerButtons();
        injectShortsButton();
        injectThumbnailBadges();
      }, 500);
    });

    // Initial pass
    setTimeout(() => {
      injectPlayerButtons();
      injectShortsButton();
      injectThumbnailBadges();
    }, 1000);
  }

  // Run when DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initObserver);
  } else {
    initObserver();
  }
})();

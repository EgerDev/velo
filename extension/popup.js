// Velo Chrome Extension - Popup Logic

document.addEventListener("DOMContentLoaded", async () => {
  let activeVideo = null;
  let activeTranscriptCues = [];
  let transcriptRequest = null;
  let currentSettings = {
    veloServerUrl: "http://127.0.0.1:8080",
    defaultPreset: "1080p",
    defaultLang: "en",
  };

  // Load Settings
  const stored = await chrome.storage.sync.get("settings");
  if (stored.settings) currentSettings = { ...currentSettings, ...stored.settings };

  // DOM Elements
  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabContents = document.querySelectorAll(".tab-content");
  const queueBadge = document.getElementById("tab-queue-badge");

  // Video Tab Elements
  const videoDetected = document.getElementById("video-detected");
  const videoNone = document.getElementById("video-none");
  const videoThumb = document.getElementById("video-thumb");
  const videoTitle = document.getElementById("video-title");
  const videoChannel = document.getElementById("video-channel");
  const videoDuration = document.getElementById("video-duration");
  const btnDl1080p = document.getElementById("btn-dl-1080p");
  const btnDlAudio = document.getElementById("btn-dl-audio");
  const btnAddQueue = document.getElementById("btn-add-queue");
  const btnOpenVelo = document.getElementById("btn-open-velo");
  const btnDl4k = document.getElementById("btn-dl-4k");
  const btnOpenTranscriptDirect = document.getElementById("btn-open-transcript-direct");
  const btnCopyCleanUrl = document.getElementById("btn-copy-clean-url");
  const btnCopyTsUrl = document.getElementById("btn-copy-ts-url");
  const manualUrlInput = document.getElementById("manual-url-input");
  const btnManualFetch = document.getElementById("btn-manual-fetch");
  const btnSyncSession = document.getElementById("btn-sync-session");
  const btnOptions = document.getElementById("btn-options");

  // Transcript Tab Elements
  const statWords = document.getElementById("stat-words");
  const statReading = document.getElementById("stat-reading");
  const btnCopyPlain = document.getElementById("btn-copy-plain");
  const btnCopySrt = document.getElementById("btn-copy-srt");
  const btnExportVtt = document.getElementById("btn-export-vtt");
  const transcriptSearch = document.getElementById("transcript-search");
  const transcriptCuesList = document.getElementById("transcript-cues-list");
  const aiPromptBtns = document.querySelectorAll(".ai-prompt-btn");

  // Queue Tab Elements
  const queueCountLabel = document.getElementById("queue-count-label");
  const queueItemsList = document.getElementById("queue-items-list");
  const btnCopyQueueUrls = document.getElementById("btn-copy-queue-urls");
  const btnDownloadQueue = document.getElementById("btn-download-queue");
  const btnClearQueue = document.getElementById("btn-clear-queue");

  // 1. Tab Switching
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabBtns.forEach((b) => b.classList.remove("active"));
      tabContents.forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      const tabId = btn.getAttribute("data-tab");
      document.getElementById(`tab-content-${tabId}`)?.classList.add("active");

      if (tabId === "queue") loadQueueUI();
      if (tabId === "transcript") {
        if (activeVideo && !activeTranscriptCues.length) loadTranscripts(activeVideo.id);
        else if (!activeVideo) showTranscriptEmpty("No video detected. Open a YouTube watch page or paste a link.");
      }
    });
  });

  // Settings & Sync buttons
  btnOptions?.addEventListener("click", () => chrome.runtime.openOptionsPage());
  btnSyncSession?.addEventListener("click", syncSessionWithVelo);

  // 2. Detect Active YouTube Video
  async function detectActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) {
      showEmptyState();
      return;
    }

    const videoId = extractVideoId(tab.url);
    if (!videoId) {
      showEmptyState();
      return;
    }

    const title = tab.title ? tab.title.replace(/ - YouTube(?: Music)?$/, "") : `Video ${videoId}`;
    const changed = activeVideo?.id !== videoId;
    activeVideo = {
      id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      title,
      author: "YouTube Creator",
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };

    if (changed) resetTranscriptState();
    renderActiveVideo(activeVideo);
  }

  // Drop cached transcript cues when the active video changes so the transcript
  // tab reloads for the new video instead of showing the previous one's text.
  function resetTranscriptState() {
    transcriptRequest?.abort();
    transcriptRequest = null;
    statWords.textContent = "0 words";
    statReading.textContent = "~0 min read";
    activeTranscriptCues = [];
    if (transcriptSearch) transcriptSearch.value = "";
    if (transcriptCuesList) {
      transcriptCuesList.innerHTML = `<div class="loading-spinner">Open the transcript tab to load it.</div>`;
    }
  }

  function renderActiveVideo(video) {
    videoNone.style.display = "none";
    videoDetected.style.display = "block";
    videoThumb.src = video.thumbnail;
    videoTitle.textContent = video.title;
    videoChannel.textContent = video.author;
    videoDuration.textContent = "YouTube";
  }

  function showEmptyState() {
    videoDetected.style.display = "none";
    videoNone.style.display = "block";
    activeVideo = null;
    resetTranscriptState();
    showTranscriptEmpty("No video detected. Open a YouTube watch page or paste a link.");
  }

  function showTranscriptEmpty(message) {
    activeTranscriptCues = [];
    if (transcriptCuesList) {
      transcriptCuesList.innerHTML = `<div class="loading-spinner">${escapeHtml(message)}</div>`;
    }
  }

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

  function presetLabel(raw) {
    return { fullhd: "1080p", hd: "720p", uhd: "4K", audio: "Audio" }[mapPreset(raw)] || "1080p";
  }

  function extractVideoId(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (host === "youtu.be") {
        const id = u.pathname.slice(1).split("?")[0] || null;
        return isVideoId(id) ? id : null;
      }
      // Only trust video paths on an actual YouTube host — otherwise any
      // https://example.com/page?v=123 would render as a detected video.
      if (!/(^|\.)youtube\.com$/.test(host)) return null;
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
    } catch {
      const match = rawUrl.match(/(?:v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      return match && isVideoId(match[1]) ? match[1] : null;
    }
    return null;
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

  async function openVelo(query) {
    const origin = await resolveVeloServerUrl(currentSettings.veloServerUrl);
    window.open(`${origin}/?${query}`, "_blank");
  }

  function videoQuery(videoId, extra = {}) {
    const params = new URLSearchParams({
      v: videoId,
      preset: extra.preset || mapPreset(currentSettings.defaultPreset),
      lang: currentSettings.defaultLang || "en",
      ...extra,
    });
    return params.toString();
  }

  const dlLabel = btnDl1080p?.querySelector("span");
  if (dlLabel) dlLabel.textContent = `Download ${presetLabel(currentSettings.defaultPreset)}`;

  // 3. Actions on Active Video
  btnDl1080p?.addEventListener("click", () => {
    if (!activeVideo) return;
    void openVelo(videoQuery(activeVideo.id, { auto: "1" }));
  });

  btnDlAudio?.addEventListener("click", () => {
    if (!activeVideo) return;
    void openVelo(videoQuery(activeVideo.id, { preset: "audio", auto: "1" }));
  });

  btnOpenVelo?.addEventListener("click", () => {
    if (!activeVideo) return;
    void openVelo(videoQuery(activeVideo.id));
  });

  btnDl4k?.addEventListener("click", () => {
    if (!activeVideo) return;
    void openVelo(videoQuery(activeVideo.id, { preset: "uhd", auto: "1" }));
  });

  btnOpenTranscriptDirect?.addEventListener("click", () => {
    if (!activeVideo) return;
    void openVelo(videoQuery(activeVideo.id, { tab: "transcript" }));
  });

  btnCopyCleanUrl?.addEventListener("click", async () => {
    if (!activeVideo) return;
    await copyWithFeedback(btnCopyCleanUrl, `https://youtu.be/${activeVideo.id}`);
  });

  function linkTime(raw) {
    if (!raw) return null;
    try {
      const url = new URL(raw);
      const hash = url.hash.slice(1);
      const value = url.searchParams.get("t") ?? url.searchParams.get("start") ??
        (hash.includes("=") ? new URLSearchParams(hash).get("t") : hash);
      if (!value) return null;
      const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(value);
      const seconds = parts
        ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)
        : /^\d+$/.test(value) ? Number(value) : null;
      return Number.isSafeInteger(seconds) ? seconds : null;
    } catch {
      return null;
    }
  }

  async function playbackTime(video) {
    if (video.sourceUrl) return linkTime(video.sourceUrl);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || extractVideoId(tab.url) !== video.id) return null;
    try {
      const response = await chrome.tabs.sendMessage(tab.id, {
        type: "VELO_PLAYBACK_TIME", id: video.id,
      });
      if (response?.id !== video.id) return null;
      if (Number.isSafeInteger(response.seconds) && response.seconds >= 0) return response.seconds;
    } catch {
      // Existing tabs can predate extension installation.
    }
    return linkTime(tab.url);
  }

  btnCopyTsUrl?.addEventListener("click", async () => {
    const video = activeVideo;
    if (!video) return;
    const seconds = await playbackTime(video).catch(() => null);
    if (video !== activeVideo) return;
    const ok = seconds !== null && await copyToClipboard(`https://youtu.be/${video.id}?t=${seconds}`);
    btnCopyTsUrl.textContent = ok ? `✓ Copied @${seconds}s`
      : seconds === null ? "Time unavailable" : "Copy failed";
    setTimeout(() => (btnCopyTsUrl.textContent = "Copy Link @ Time"), 1800);
  });

  btnAddQueue?.addEventListener("click", async () => {
    if (!activeVideo) return;
    // The background answers {ok:false,error} when the queue write fails, and
    // sendMessage itself rejects when the service worker is gone — claiming
    // "Added to Queue" for either leaves the user believing it was saved.
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: "QUEUE_ADD",
        item: {
          id: activeVideo.id,
          url: activeVideo.url,
          title: activeVideo.title,
          addedAt: Date.now(),
        },
      });
    } catch (err) {
      res = { ok: false, error: err?.message || String(err) };
    }
    if (res?.ok) {
      btnAddQueue.title = "";
      btnAddQueue.innerHTML = "<span>✓ Added to Queue</span>";
    } else {
      btnAddQueue.title = res?.error || "The Velo background worker did not respond.";
      btnAddQueue.innerHTML = "<span>⚠ Couldn’t queue</span>";
    }
    setTimeout(() => {
      btnAddQueue.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        <span>Add to Queue</span>
      `;
    }, 1500);
    updateQueueBadgeCount();
  });

  manualUrlInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") btnManualFetch?.click();
  });

  btnManualFetch?.addEventListener("click", () => {
    const val = manualUrlInput.value.trim();
    const id = extractVideoId(val);
    if (!id) {
      const hint = /(?:[?&]list=|\/playlist)/i.test(val)
        ? "That's a playlist — open a video from it, then queue."
        : "Paste a YouTube watch, Shorts, or live URL.";
      if (manualUrlInput) manualUrlInput.placeholder = hint;
      return;
    }
    activeVideo = {
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      sourceUrl: val,
      title: `YouTube Video (${id})`,
      author: "YouTube Creator",
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    };
    // Drop the previous video's transcript, or the transcript tab's
    // load guard (activeVideo && !cues.length) sees stale cues and the
    // Copy/AI actions would emit video A's text under video B's title.
    resetTranscriptState();
    renderActiveVideo(activeVideo);
  });

  // 4. Transcript AI Studio
  async function loadTranscripts(videoId) {
    if (transcriptRequest) return;
    const request = new AbortController();
    transcriptRequest = request;
    transcriptCuesList.innerHTML = `<div class="loading-spinner">Fetching transcript text…</div>`;
    try {
      // Direct YouTube timedtext fetch with ASR fallback
      const lang = currentSettings.defaultLang || "en";
      const url = new URL("https://www.youtube.com/api/timedtext");
      url.searchParams.set("v", videoId);
      url.searchParams.set("fmt", "json3");
      let events;
      for (const language of new Set([lang, "en"])) {
        url.searchParams.set("lang", language);
        for (const kind of ["", "asr"]) {
          if (kind) url.searchParams.set("kind", kind);
          else url.searchParams.delete("kind");
          const res = await fetch(url.href, { signal: request.signal });
          if (request.signal.aborted) return;
          if (!res.ok) continue;
          // An unavailable track can be an empty 200 response.
          const data = await res.json().catch(() => null);
          if (request.signal.aborted) return;
          if (Array.isArray(data?.events) && data.events.length) {
            events = data.events;
            break;
          }
        }
        if (events) break;
      }
      if (!events) throw new Error("No captions returned for that language");

      const parsedCues = [];
      events.forEach((ev, idx) => {
        if (!ev.segs) return;
        const text = ev.segs.map((s) => s.utf8).join("").trim();
        if (!text) return;
        const startSec = (ev.tStartMs || 0) / 1000;
        const m = Math.floor(startSec / 60);
        const s = Math.floor(startSec % 60);
        const timeFormatted = `${m}:${String(s).padStart(2, "0")}`;
        parsedCues.push({ id: idx, start: startSec, startFormatted: timeFormatted, text });
      });

      activeTranscriptCues = parsedCues;
      renderCues(parsedCues);
    } catch {
      if (request.signal.aborted) return;
      transcriptCuesList.innerHTML = `
        <div class="loading-spinner">
          <p>Captions unavailable. Try opening Transcript Studio.</p>
          <button id="btn-open-transcript-velo" class="btn btn-sm btn-secondary" style="margin-top: 8px;">
            Open Velo Transcript Studio
          </button>
        </div>
      `;
      document.getElementById("btn-open-transcript-velo")?.addEventListener("click", () => {
        void openVelo(videoQuery(videoId, { tab: "transcript" }));
      });
    } finally {
      if (transcriptRequest === request) transcriptRequest = null;
    }
  }

  function renderCues(cues) {
    if (!cues.length) {
      transcriptCuesList.innerHTML = `<div class="loading-spinner">No transcript cues found.</div>`;
      return;
    }

    const fullText = cues.map((c) => c.text).join(" ");
    const words = fullText.split(/\s+/).length;
    statWords.textContent = `${words.toLocaleString()} words`;
    statReading.textContent = `~${Math.max(1, Math.round(words / 200))} min read`;

    transcriptCuesList.innerHTML = cues
      .map(
        (c) => `
        <div class="cue-item">
          <span class="cue-time">${c.startFormatted}</span>
          <span class="cue-text">${escapeHtml(c.text)}</span>
        </div>
      `,
      )
      .join("");
  }

  transcriptSearch?.addEventListener("input", (e) => {
    const q = e.target.value.toLowerCase().trim();
    if (!q) {
      renderCues(activeTranscriptCues);
      return;
    }
    const filtered = activeTranscriptCues.filter((c) => c.text.toLowerCase().includes(q));
    renderCues(filtered);
  });

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          return document.execCommand("copy");
        } finally {
          ta.remove();
        }
      } catch {
        return false;
      }
    }
  }

  // Keep the original label across quick retries and ignore late copy results.
  const copyFeedback = new WeakMap();
  async function copyWithFeedback(button, text) {
    const previous = copyFeedback.get(button);
    if (previous) clearTimeout(previous.timer);
    const feedback = { label: previous?.label ?? button.innerHTML };
    copyFeedback.set(button, feedback);
    const copied = await copyToClipboard(text);
    if (copyFeedback.get(button) !== feedback) return;
    button.textContent = copied ? "✓ Copied" : "Copy failed";
    feedback.timer = setTimeout(() => {
      button.innerHTML = feedback.label;
      copyFeedback.delete(button);
    }, 1500);
  }

  // 1-Click AI Prompts
  aiPromptBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!activeTranscriptCues.length || !activeVideo) return;
      const type = btn.getAttribute("data-prompt");
      const transcriptText = type === "chapters"
        ? activeTranscriptCues.map((c) => `${c.startFormatted} ${c.text}`).join("\n")
        : activeTranscriptCues.map((c) => c.text).join(" ");
      let promptInstr = "";

      if (type === "summary") {
        promptInstr = "Please provide an executive summary, key takeaways, and main themes of this video transcript:";
      } else if (type === "notes") {
        promptInstr = "Please create structured study notes with bullet points, core concepts, and key definitions from this transcript:";
      } else if (type === "qa") {
        promptInstr = "Generate 5-10 insightful questions and answers based on this video transcript:";
      } else if (type === "chapters") {
        promptInstr = "Generate YouTube video chapter timestamps (00:00 - Intro, etc.) based on these timestamped sections:";
      }

      const fullPrompt = `${promptInstr}\n\nVIDEO: ${activeVideo.title}\n\nTRANSCRIPT:\n${transcriptText}`;
      await copyWithFeedback(btn, fullPrompt);
    });
  });

  btnCopyPlain?.addEventListener("click", async () => {
    if (!activeTranscriptCues.length) return;
    const text = activeTranscriptCues.map((c) => c.text).join(" ");
    await copyWithFeedback(btnCopyPlain, text);
  });

  /**
   * SubRip demands HH:MM:SS,mmm. `startFormatted` is an M:SS display string, so
   * interpolating it produced "0:03,000" and "62:05,000" — no hours field and no
   * wrap at 60 minutes, which no player will load.
   */
  function srtTime(seconds) {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const pad = (n, width) => String(n).padStart(width, "0");
    return `${pad(Math.floor(ms / 3600000), 2)}:${pad(Math.floor((ms % 3600000) / 60000), 2)}:${pad(Math.floor((ms % 60000) / 1000), 2)},${pad(ms % 1000, 3)}`;
  }

  /** Each cue runs until the next one, not for a hardcoded 500 ms. */
  function cueEnd(index) {
    return activeTranscriptCues[index + 1]?.start ?? activeTranscriptCues[index].start + 2;
  }

  btnCopySrt?.addEventListener("click", async () => {
    if (!activeTranscriptCues.length) return;
    const srt = activeTranscriptCues
      .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(cueEnd(i))}\n${c.text}\n`)
      .join("\n");
    await copyWithFeedback(btnCopySrt, srt);
  });

  btnExportVtt?.addEventListener("click", async () => {
    if (!activeTranscriptCues.length) return;
    const body = activeTranscriptCues
      .map(
        (c, i) =>
          `${srtTime(c.start).replace(",", ".")} --> ${srtTime(cueEnd(i)).replace(",", ".")}\n${c.text}`,
      )
      .join("\n\n");
    const blob = new Blob([`WEBVTT\n\n${body}`], { type: "text/vtt" });
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${activeVideo?.id || "transcript"}.vtt`;
    a.click();
    URL.revokeObjectURL(href);
    btnExportVtt.textContent = "✓ Saved";
    setTimeout(() => (btnExportVtt.textContent = "Download .VTT"), 1500);
  });

  // 5. Queue Tab Logic
  async function loadQueueUI() {
    let queue = [];
    try {
      const res = await chrome.runtime.sendMessage({ type: "QUEUE_GET" });
      queue = res?.queue || [];
    } catch (err) {
      console.warn("[Velo] Failed to fetch queue from background worker:", err);
    }
    queueCountLabel.textContent = `${queue.length} video(s) in queue`;
    queueBadge.textContent = String(queue.length);

    if (!queue.length) {
      queueItemsList.innerHTML = `<div class="loading-spinner">No videos queued. Add with right-click or in-page button!</div>`;
      return;
    }

    queueItemsList.innerHTML = queue
      .map(
        (item) => `
        <div class="queue-item" data-id="${escapeHtml(item.id)}">
          <div class="queue-item-info">
            <div class="queue-item-title">${escapeHtml(item.title || item.id)}</div>
            <div class="queue-item-date">Added ${new Date(item.addedAt).toLocaleDateString()}</div>
          </div>
          <button class="queue-item-remove" data-remove="${escapeHtml(item.id)}" title="Remove">✕</button>
        </div>
      `,
      )
      .join("");

    // Hook remove buttons with robust event handling
    document.querySelectorAll("[data-remove]").forEach((b) => {
      b.addEventListener("click", async (e) => {
        const btn = e.target && e.target.closest ? e.target.closest("[data-remove]") : e.target;
        const id = btn ? btn.getAttribute("data-remove") : null;
        if (id) {
          await chrome.runtime.sendMessage({ type: "QUEUE_REMOVE", id });
          loadQueueUI();
        }
      });
    });
  }

  btnCopyQueueUrls?.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "QUEUE_GET" });
    const queue = res?.queue || [];
    if (!queue.length) return;
    const text = queue.map((i) => `https://www.youtube.com/watch?v=${i.id}`).join("\n");
    await copyWithFeedback(btnCopyQueueUrls, text);
  });

  btnDownloadQueue?.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "QUEUE_GET" });
    const queue = res?.queue || [];
    if (!queue.length) return;
    const ids = queue.map((i) => i.id).join(",");
    void openVelo(`batch=${ids}&preset=${mapPreset(currentSettings.defaultPreset)}`);
  });

  btnClearQueue?.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "QUEUE_CLEAR" });
    loadQueueUI();
  });

  async function updateQueueBadgeCount() {
    const res = await chrome.runtime.sendMessage({ type: "QUEUE_GET" });
    queueBadge.textContent = String(res?.queue?.length || 0);
  }

  // 6. 1-Click Cookie Session Sync with Velo
  async function syncSessionWithVelo() {
    btnSyncSession.classList.add("spinning");
    try {
      const cookieRes = await chrome.runtime.sendMessage({ type: "GET_SESSION_COOKIES" });
      if (cookieRes?.hasLogin && cookieRes?.cookieHeader) {
        const copied = await copyToClipboard(cookieRes.cookieHeader);
        if (!copied) {
          btnSyncSession.title = "Couldn’t copy cookies. Check clipboard permission and try again.";
          return;
        }
        await chrome.storage.local.remove("velo_synced_cookies");
        await openVelo("cookie_sync=1");
      } else {
        btnSyncSession.title = "No YouTube session found — sign in to YouTube first.";
      }
    } catch (err) {
      // A rejected sendMessage otherwise leaves the spinner turning forever and
      // the error unhandled.
      btnSyncSession.title = `Session sync failed: ${err?.message || err}`;
    } finally {
      setTimeout(() => btnSyncSession.classList.remove("spinning"), 600);
    }
  }

  function escapeHtml(str) {
    return (str || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]);
  }

  // Run initialization
  await detectActiveTab();
  await updateQueueBadgeCount();
  const statusMessage = document.getElementById("status-message");
  if (statusMessage) {
    const origin = await resolveVeloServerUrl(currentSettings.veloServerUrl);
    statusMessage.textContent = `Opens ${origin}`;
  }
});

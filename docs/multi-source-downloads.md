# Public video links in Velo

Paste a public HTTPS link in **Single video**. Select a quality, choose **Download** or open **Clip & Cut** and enter start and end times in seconds. Clips use H.264 MP4 and can be up to 10 minutes. The worker downloads the source before cutting it, so input limits still apply. If the source has VTT or SRT captions, the captions menu downloads the full track.

**Bulk & playlists** accepts mixed lists. YouTube items keep the existing queue. Other sites get a separate list of up to 50 unique links in the current workspace. Click a row for individual options or download the best available version of each video in sequence. Browsers may ask for permission to download multiple files. Switching tabs stops a running external batch. Refreshing clears the external list.

The full browser extension adds **Open video in Velo** to the context menu. Reinstall the full extension from Velo or reload an updated unpacked copy. Set **Velo Web Server URL** to your Velo HTTPS origin in extension settings. It hands the link to the app in a URL fragment, which the app removes on opening. It requests no additional permissions and never triggers an automatic save. The browser and extension can still see the link.

Only use media you have permission to save. Live streams, protected or encrypted streams, login-only videos, playlists outside YouTube and browser-local blob URLs are unsupported. A site match cannot guarantee a download. Upstream sites may restrict access by location, network or link.

## Coverage

| Source | Verification on this host |
| --- | --- |
| MP4 | MDN's [CC0 flower clip](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4) passed original, clip and bulk saves in Chromium. |
| WebM, MOV, MKV, extensionless MP4 | Generated fixtures passed original downloads. |
| HTML video, finite HLS, finite DASH | Generated fixtures passed, including an HTML caption track and separate DASH audio. |
| Vimeo, Twitch Clips | Public examples returned selectable qualities. Full saves from these providers remain unverified. |
| Dailymotion, Instagram, TikTok, Reddit | Experimental. Public samples encountered access restrictions on this deployment. |

Plain text searches, YouTube playlists, channels, transcripts, sign-in and numeric quality IDs keep the original YouTube flow. External sources do not receive any saved session. Local Library entries retain only recognized canonical page links, quality preferences and clip times. Temporary or signed links and direct files are excluded. Reopening a page always requests fresh options.

## Linux runtime

Run the app on a Linux host with Python 3.13, libseccomp.so.2 and adjacent FFmpeg and ffprobe binaries. FFmpeg 9.0.1 with libx264 and AAC was tested. The static imageio-ffmpeg 7.0.2 binary failed the stream fixtures. Use absolute paths and a dedicated virtual environment.

```sh
python3.13 -m venv "$HOME/.velo-media"
export VELO_MEDIA_PYTHON="$HOME/.velo-media/bin/python"
"$VELO_MEDIA_PYTHON" -m pip install yt-dlp==2026.12.12
export VELO_MEDIA_FFMPEG=/usr/bin/ffmpeg
"$VELO_MEDIA_PYTHON" -B scripts/test_public_media.py
node scripts/run-ts-tests.mjs src/lib/public-media.test.ts
```

Set these environment variables on the running server and restart it after changes. The defaults are python3 and /usr/bin/ffmpeg. The Python worker source is bundled during the Vite build. The interpreter, dependencies and binaries are separate. A serverless build alone does not provision them. The lookup cache lives in one Node process, so route both requests to the same instance. Use a dedicated job service and shared expiring storage before scaling across instances.

The [worker policy](../scripts/public_media.py) lists approved HTTPS entry hosts and media domains. Add only trusted public origins to `VELO_MEDIA_HOSTS` as comma-separated exact hostnames without schemes, ports or paths. Include any additional media hosts required by those origins. `VELO_DISABLED_PROVIDERS` accepts a comma-separated list drawn from `vimeo,dailymotion,twitch,reddit,tiktok,instagram,direct`.

## Request and resource limits

- The [API](../src/routes/api/media.ts) checks request origin, metadata budgets and download quota. It refunds failed saves. Resolve returns opaque choices tied to the caller for 10 minutes. Save accepts only those choices and optional numeric cut times. A restart or cache eviction requires a fresh fetch.
- The [server adapter](../src/lib/public-media.server.ts) reuses the bounded download pool and streamed attachment response. The browser buffers each file for validation and saving. Keep free scratch space for inputs, joined output and temporary files. The job budget is 256 MiB of combined upstream data, including manifests and separate tracks, with a 256 MiB output limit. A resolve has 16 MiB and 35 seconds. A save has 180 seconds. Jobs allow up to 800 broker requests.
- The broker restricts HTTPS requests and redirects to approved hosts and public IPv4 addresses. The extractor and FFmpeg inherit socket restrictions. Worker failures return plain errors without upstream URLs. This is local process isolation. For a public multi-user deployment, also run under a dedicated unprivileged account with independent network, filesystem, memory and disk controls.
- The offline Python suite substitutes an in-memory HTTPS fixture connection. It generates silent test patterns and checks decoded frames, audio, clipping, captions, original bytes, source rules and manifest rejection. It requires the worker runtime and runs separately from npm test.

With Velo running locally, run `node scripts/public-media-smoke.mjs http://127.0.0.1:8081/` for the opt-in live MDN check. Set `CHROMIUM_PATH` to a local Chromium binary if needed. The check consumes normal guest quota.

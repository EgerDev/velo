# Velo

YouTube media downloader, stream diagnostic engine, proxy operations console, and interactive transcript suite built on TanStack Start (React 19, Vite, Nitro/Vercel) with PGLite/PostgreSQL and Better Auth.

## Prerequisites

- **Node.js** 22+ and **npm** 10+
- **Python 3 / `yt-dlp` / `ffmpeg`** *(optional locally; required for server-side 1080p muxing)*:

  ```bash
  python3 -m pip install -U "yt-dlp[default,curl-cffi]"
  ```

  On PEP 668 systems (Debian 12+ / Ubuntu 23.04+), install into a virtualenv and set `VELO_PYTHON`:

  ```bash
  python3 -m venv ~/.velo-py
  ~/.velo-py/bin/pip install -U "yt-dlp[default,curl-cffi]"
  export VELO_PYTHON=~/.velo-py/bin/python
  ```

## Local Development & Verification

```bash
npm ci
npm run dev          # 0.0.0.0:8080
npm test             # scripts + src TS tests
npm run typecheck
npm run lint
npm run build        # production Vercel/Nitro bundle + DB migrations
```

## Shared Databases Need a Vault Key

Live Google session cookies (and proxy credentials) are encrypted at rest. An
app with a shared `DATABASE_URL` — development included — must set
`VELO_VAULT_KEY` (32-byte base64/hex key, or any strong secret); cookie saves
fail closed without it, because a process-local key would make saved sessions
unreadable to every other process sharing that database. The embedded PGLite
preview encrypts with a process-stable key and needs nothing.

## Keeping Extraction Dependencies Current

`youtubei.js`, `bgutils-js`, and `yt-dlp` track YouTube player changes:

```bash
npm run update:check   # report outdated packages (CI check)
npm run update:deps    # apply verified in-range updates + yt-dlp (auto-rolls back on failure)
```

Flags: `--major`, `--pinned`, `--dry-run`, `--only=pkg,pkg`, `--skip-tests`, `--skip-ytdlp`.

## License

MIT

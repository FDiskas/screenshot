# SnapService - Beautiful URL Screenshots

A high-performance screenshot service built with **Bun**, **Puppeteer**, **Hono**, and **React**. This service captures high-fidelity 296x166 px screenshots with domain-level caching and a built-in safety API.

It also applies private DNS filtering during capture to block many malware/ad domains and hides common cookie-consent popups before rendering screenshots.

## 🚀 Getting Started

### Prerequisites

- [Bun](https://bun.sh) (v1.0.0 or higher)
- [Puppeteer Dependencies](https://pptr.dev/guides/installation) (Headless Chrome)

### Installation

1. Clone the repository
2. Install dependencies:
   ```bash
   bun install
   ```
3. No database setup required.

### Start the Service

To run in development mode with hot-reloading:

```bash
bun run dev
```

To run in production mode:

```bash
bun run start
```

_The service will start at `http://localhost:3001`._

## 🛠️ API Usage

### Capture Screenshot

`GET /api/screenshot?url=https://example.com`

**Features:**

- **Instant Placeholder**: Returns a "Processing..." PNG immediately if the screenshot isn't cached.
- **Auto Validation**: Rejects non-HTTPS URLs and check against `is.coders.lt` safety API.
- **Redirect Support**: Fully follows browser redirects.
- **Domain Capture**: Requests are normalized to domain-only screenshots (path/query are ignored), except on hosts listed in `CONFIG.screenshot.pathScopedSites`, where part of the path identifies a separate site. Each rule has a `host` (exact, or `*.example.com` for subdomains) and a `path` regex whose match is kept:
  - `*.github.io` keeps the project: `user.github.io/repo`
  - `www.npmjs.com` keeps the package: `www.npmjs.com/package/name` (and `@scope/name`)
- **No-Placeholder Mode**: Add `fallback=none` to get the real HTTP status (202, 400, 403, 404, 418, 495, 500, 504, …) with an empty body instead of a placeholder PNG whenever no successful screenshot is available. An `<img>` then fires `onerror`, so failed previews can be hidden:
  ```html
  <img src="/api/screenshot?url=https://example.com&fallback=none" onerror="this.remove()" />
  ```
  Works on `/api/raw` too. Without the parameter, placeholders are returned with HTTP 200 as before.
- **Private DNS Filtering**: Browser capture runs with secure DNS-over-HTTPS (private profile) to reduce ads/malware content in rendered screenshots.
- **Consent Cleanup**: Common cookie and consent overlays are hidden before capture for cleaner previews.

## 🔒 Capture Hygiene

- **Private DNS-over-HTTPS**: SnapService launches Chromium with secure DoH using a private DNS template from project config.
- **Ad/Malware Domain Blocking**: DNS-level filtering helps prevent known ad/tracker/malware hosts from loading in screenshots.
- **Cookie Popup Suppression**: The capture pipeline injects style rules and runtime DOM cleanup to hide common cookie/consent banners.

## 🧹 Maintenance & Storage

### Caching Strategy

- **File System Only**: No metadata database or JSON index is stored.
- **Directory Layout**: Screenshots are stored by TLD and then full domain.
  - `public/screenshots/com/www.example.com/[timestamp]-[hash]-[width]x[height].png`
  - `public/screenshots/lt/www.lrt.lt/[timestamp]-[hash]-[width]x[height].png`
- **Capture Status**: A failed capture is stored as a placeholder image with the status in its filename, e.g. `[timestamp]-[hash]-480x270-s404.png`. Files without the `-s` suffix are successful captures.
- **TTL**: Images are valid for **1 month** only. Failed captures are kept for **24 hours** (`CONFIG.cache.failedMaxAgeMs`): until then they are served from cache without a new capture, and the first request after that retries the capture once.

### Maintenance Tasks

- **Manual Cleanup**: To purge expired screenshots, run:
  ```bash
  # This can be scheduled via Cron
  bun run src/db/cleanup.ts
  ```
- **Puppeteer Cache**: If screenshots fail to load, ensure your environment has the necessary Chrome/Chromium binaries installed.

## 📦 Tech Stack

- **Runtime**: Bun
- **Server/SSR**: Hono + React
- **Engine**: Puppeteer (Headless Chrome)
- **Styling**: Tailwind CSS + Shadcn
- **Persistence**: File system only
- **Image Processing**: Sharp

---

## 🛠️ Development Notes

To run this on Docker - I usually do like this

> apt-get update && apt-get install -y libjemalloc-dev libgbm1 libnss3 libatk-bridge2.0-0 libgtk-3-0 libasound2 fonts-liberation && npm install -g bun && bun install && bun x puppeteer browsers install chrome

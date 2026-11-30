# --- Shared with FDiskas/car-check: keep these lines identical in both repos ---
# Docker reuses a layer only when every instruction up to it matches, so the
# base, the Chrome libraries and Chrome itself are stored on the host once.
FROM oven/bun:1.4.5
WORKDIR /app
ENV PUPPETEER_CACHE_DIR=/app/.cache/puppeteer
RUN apt-get update && apt-get install -y \
      ca-certificates fonts-liberation tini \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatomic1 libcairo2 libcups2 \
      libdbus-1-3 libdrm2 libexpat1 libfontconfig1 libgbm1 libgdk-pixbuf-2.0-0 \
      libglib2.0-0 libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 libpangocairo-1.0-0 \
      libx11-6 libx11-xcb1 libxcb1 libxcomposite1 libxcursor1 libxdamage1 \
      libxext6 libxfixes3 libxi6 libxkbcommon0 libxrandr2 libxrender1 libxss1 \
      libxtst6 \
  && rm -rf /var/lib/apt/lists/*
# The Chrome build puppeteer 24.40.0 expects
RUN bun x @puppeteer/browsers@2.13.0 install chrome@146.0.7680.153 \
      --path /app/.cache/puppeteer \
  && rm -rf /root/.bun/install/cache
# --- End of shared part ---

# Bun version in FROM: keep in sync with package.json (packageManager).
# Chrome stays root-owned: the `bun` user only needs to read and execute it,
# and a chown would copy all of Chrome into one more layer.

COPY package.json bun.lock ./
RUN PUPPETEER_SKIP_DOWNLOAD=1 bun install --frozen-lockfile
# No-op while the Chrome above matches puppeteer; after a puppeteer upgrade it
# downloads the right build, so captures keep working even before the shared
# Chrome version is bumped
RUN bun x puppeteer browsers install chrome

COPY . .

# Screenshots (mounted volume) and the CSS built by `bun start` are written here
RUN mkdir -p /app/public/screenshots && chown -R bun:bun /app/public

USER bun
VOLUME ["/app/public/screenshots"]
EXPOSE 3000
# Chrome's helpers (crashpad, zygote, renderers) outlive browser.close() and are
# re-parented to PID 1. bun never reaps them, so as PID 1 it piled up 700+
# zombie processes in production. tini reaps them; -g forwards SIGTERM
# to the whole group, as `bun start` runs the server under `bun run`.
ENTRYPOINT ["tini", "-g", "--"]
CMD ["bun", "start"]

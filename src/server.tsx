import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { reactRenderer } from "@hono/react-renderer";
import { type Context, Hono } from "hono";
import { serveStatic } from "hono/bun";
import type { BlankEnv, BlankInput } from "hono/types";
import type { StatusCode } from "hono/utils/http-status";
import { DocsPage } from "./components/DocsPage";
import { GalleryPage } from "./components/GalleryPage";
import { LandingPage } from "./components/LandingPage";
import { Layout } from "./components/layout";
import { PrivacyPage } from "./components/PrivacyPage";
import { CONFIG } from "./config";
import { dbService } from "./db";
import { parseScreenshotMeta, SUCCESS_STATUS } from "./lib/cache";
import { hatchet } from "./lib/hatchet";
import { getStatusPlaceholder } from "./lib/placeholder";
import {
  type FallbackMode,
  isValidScreenshotUrl,
  parseFallbackMode,
  parseScreenshotParams,
  resolveScreenshotDomain,
  type ScreenshotParams,
} from "./lib/request";
import { checkRobotsTxt } from "./lib/robots";
import { checkSafety } from "./lib/safety";
import { CleanupWorkflow } from "./lib/workflows/cleanup.workflow";
import { PurgeWorkflow } from "./lib/workflows/purge.workflow";
import { ScreenshotWorkflow } from "./lib/workflows/screenshot.workflow";

let isWorkerRunning = true;

async function startWorkerLoop() {
  let retryCount = 0;
  const initialBackoffMs = 2_000;
  const maxBackoffMs = 30_000;

  while (isWorkerRunning) {
    try {
      console.log(
        `[Hatchet Worker] Initializing worker '${CONFIG.worker.name}'...`,
      );
      const worker = await hatchet.worker(CONFIG.worker.name, {
        slots: CONFIG.worker.slots,
      });
      await worker.registerWorkflow(ScreenshotWorkflow);
      await worker.registerWorkflow(CleanupWorkflow);
      await worker.registerWorkflow(PurgeWorkflow);

      console.log(
        `[Hatchet Worker] Starting worker '${CONFIG.worker.name}'...`,
      );
      retryCount = 0;
      await worker.start();
      console.warn(
        `[Hatchet Worker] Worker '${CONFIG.worker.name}' stopped listening.`,
      );
    } catch (error) {
      if (!isWorkerRunning) break;
      retryCount++;
      const backoffMs = Math.min(
        initialBackoffMs * 2 ** Math.min(retryCount - 1, 6),
        maxBackoffMs,
      );
      console.error(
        `[Hatchet Worker] Worker failed or disconnected (attempt ${retryCount}). Reconnecting in ${Math.round(backoffMs / 1000)}s...`,
        error,
      );
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
}

startWorkerLoop().catch((err) => {
  console.error("[Hatchet Worker] Fatal error in worker loop:", err);
});

const app = new Hono();
/** Last time we enqueued a Hatchet screenshot event per domain (debounce / duplicate suppression). */
const recentTriggerByDomain = new Map<string, number>();
const toMaxAgeSeconds = (ms: number): number =>
  Math.max(0, Math.floor(ms / 1000));
const screenshotCacheControl = `public, max-age=${toMaxAgeSeconds(CONFIG.cache.maxAgeMs)}, immutable`;
/** Not immutable: once it expires the client asks again and the server retries the capture. */
const failedCaptureCacheControl = `public, max-age=${toMaxAgeSeconds(CONFIG.cache.failedMaxAgeMs)}`;
const noStoreCacheControl = "no-store, no-cache, must-revalidate";
const cacheControlFor = (status: number): string =>
  status === SUCCESS_STATUS
    ? screenshotCacheControl
    : failedCaptureCacheControl;
const HTTP_STATUS = {
  accepted: 202,
  badRequest: 400,
  forbidden: 403,
  robotsDisallowed: 418,
  badGateway: 502,
} as const;
const MIN_RESPONSE_STATUS = 200;
const MAX_RESPONSE_STATUS = 599;
const triggerMapMaxAgeMs = CONFIG.server.processingRetryMs * 4;

// Periodic memory cleanup — evict stale trigger timestamps so the map does not grow forever.
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [domain, timestamp] of recentTriggerByDomain.entries()) {
    if (now - timestamp > triggerMapMaxAgeMs) {
      recentTriggerByDomain.delete(domain);
    }
  }
  // Aggressive garbage collection to keep Bun memory usage low on idle
  if (typeof Bun !== "undefined" && Bun.gc) {
    Bun.gc(false);
  }
}, triggerMapMaxAgeMs);

// Cleanup interval on process exit to prevent memory leak
const shutdown = () => {
  isWorkerRunning = false;
  clearInterval(cleanupInterval);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", shutdown);

// Static files
app.use("/index.css", serveStatic({ path: "./public/index.css" }));
app.use("/favicon.svg", serveStatic({ path: "./public/favicon.svg" }));
app.use(
  "/screenshots/*",
  serveStatic({
    root: "./public",
    onFound: (path, c) => {
      const status =
        parseScreenshotMeta(basename(path))?.status ?? SUCCESS_STATUS;
      c.header("Cache-Control", cacheControlFor(status));
    },
  }),
);

// SSR Renderer
type RendererProps = { title?: string; children?: React.ReactNode };
app.use(
  "*",
  reactRenderer(({ children, ...props }: RendererProps) => {
    const title = props.title || CONFIG.server.defaultTitle;
    return <Layout title={title}>{children}</Layout>;
  }),
);

// Routes
app.get("/", (c) => {
  const latest = dbService.getLatest();
  const origin = getRequestOrigin(c);
  return c.render(<LandingPage latest={latest} origin={origin} />, {
    title: CONFIG.server.homeTitle,
  });
});

app.get("/gallery", (c) => {
  const latest = dbService.getLatest(0, CONFIG.server.galleryPageSize);
  return c.render(<GalleryPage latest={latest} />, {
    title: `Gallery - ${CONFIG.server.defaultTitle}`,
  });
});

app.get("/docs", (c) => {
  const origin = getRequestOrigin(c);
  return c.render(<DocsPage origin={origin} />, {
    title: CONFIG.server.docsTitle,
  });
});

function getRequestOrigin(c: Context): string {
  const proto =
    c.req.header("x-forwarded-proto") ||
    new URL(c.req.url).protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host") || c.req.header("host");
  return host ? `${proto}://${host}` : new URL(c.req.url).origin;
}

app.get("/privacy", (c) => {
  return c.render(<PrivacyPage />, {
    title: `Privacy Policy - ${CONFIG.server.defaultTitle}`,
  });
});

type CacheMode = "image" | "redirect";

interface ScreenshotRequest extends ScreenshotParams {
  domain: string;
  cacheMode: CacheMode;
  fallback: FallbackMode;
}

interface PlaceholderOptions {
  width: number;
  height: number;
  cacheControl: string;
}

async function statusPlaceholderResponse(
  c: Context,
  status: number,
  options: PlaceholderOptions,
) {
  const buffer = await getStatusPlaceholder(
    status,
    options.width,
    options.height,
  );
  return c.body(new Uint8Array(buffer), SUCCESS_STATUS, {
    "Content-Type": "image/png",
    "Cache-Control": options.cacheControl,
  });
}

/** Statuses outside the range a Response accepts are reported as a bad gateway. */
function toResponseStatus(status: number): StatusCode {
  const isValid =
    Number.isInteger(status) &&
    status >= MIN_RESPONSE_STATUS &&
    status <= MAX_RESPONSE_STATUS;
  return (isValid ? status : HTTP_STATUS.badGateway) as StatusCode;
}

function emptyStatusResponse(c: Context, status: number, cacheControl: string) {
  return c.body(null, toResponseStatus(status), {
    "Cache-Control": cacheControl,
  });
}

/** A cached failed capture is served until it expires, so a failing site is not re-captured on every request. */
async function handleCacheHit(c: Context, request: ScreenshotRequest) {
  const { url, domain, width, height, cacheMode, fallback } = request;
  const existing = dbService.getByUrl(url, width, height);
  if (!existing?.image_path) {
    return null;
  }

  recentTriggerByDomain.delete(domain);
  const cacheControl = cacheControlFor(existing.status);
  const isFailedCapture = existing.status !== SUCCESS_STATUS;
  if (isFailedCapture && fallback === "none") {
    return emptyStatusResponse(c, existing.status, cacheControl);
  }

  if (cacheMode === "redirect") {
    const response = c.redirect(existing.image_path, 302);
    response.headers.set("Cache-Control", cacheControl);
    return response;
  }

  try {
    const fileBuffer = await readFile(`./public${existing.image_path}`);
    return c.body(new Uint8Array(fileBuffer), SUCCESS_STATUS, {
      "Content-Type": "image/png",
      "Cache-Control": cacheControl,
    });
  } catch {
    return null;
  }
}

function triggerHatchetEventDebounced(
  domain: string,
  domainUrl: string,
  width: number,
  height: number,
) {
  const now = Date.now();
  const lastTrigger = recentTriggerByDomain.get(domain) || 0;
  const shouldTrigger =
    lastTrigger === 0 || now - lastTrigger > CONFIG.server.processingRetryMs;

  if (shouldTrigger) {
    recentTriggerByDomain.set(domain, now);
    hatchet.events
      .push(CONFIG.server.screenshotEventName, {
        url: domainUrl,
        width,
        height,
      })
      .catch((err) => {
        recentTriggerByDomain.delete(domain);
        console.error("Hatchet trigger error:", err);
      });
  } else {
    const waitMs = CONFIG.server.processingRetryMs - (now - lastTrigger);
    console.info(
      `[screenshot] Skipping duplicate Hatchet event for ${domain}; next eligible in ~${Math.max(0, Math.ceil(waitMs / 1000))}s`,
    );
  }
}

const handleScreenshotRequest = async (
  c: Context<BlankEnv, "/api/screenshot" | "/api/raw", BlankInput>,
  cacheMode: CacheMode,
) => {
  const params = parseScreenshotParams(
    c.req.query("url"),
    c.req.query("width"),
    c.req.query("height"),
  );

  if (!params) {
    return c.text("URL is required", HTTP_STATUS.badRequest);
  }

  const { url, width, height } = params;
  const fallback = parseFallbackMode(c.req.query("fallback"));
  const respondWithStatus = (
    status: number,
    cacheControl = screenshotCacheControl,
  ) =>
    fallback === "none"
      ? emptyStatusResponse(c, status, cacheControl)
      : statusPlaceholderResponse(c, status, { width, height, cacheControl });

  if (!isValidScreenshotUrl(url)) {
    return respondWithStatus(HTTP_STATUS.badRequest);
  }

  const resolved = resolveScreenshotDomain(url);
  if (!resolved) {
    return respondWithStatus(HTTP_STATUS.badRequest);
  }

  const { domain, domainUrl } = resolved;

  const cachedResponse = await handleCacheHit(c, {
    ...params,
    domain,
    cacheMode,
    fallback,
  });
  if (cachedResponse) {
    return cachedResponse;
  }

  if (!(await checkSafety(domainUrl))) {
    return respondWithStatus(HTTP_STATUS.forbidden, failedCaptureCacheControl);
  }

  if (!(await checkRobotsTxt(domainUrl))) {
    return respondWithStatus(
      HTTP_STATUS.robotsDisallowed,
      failedCaptureCacheControl,
    );
  }

  triggerHatchetEventDebounced(domain, domainUrl, width, height);

  const response = await respondWithStatus(
    HTTP_STATUS.accepted,
    noStoreCacheControl,
  );
  response.headers.set(
    "Refresh",
    String(CONFIG.server.processingRefreshSeconds),
  );
  return response;
};

app.get("/api/screenshot", async (c) => {
  return handleScreenshotRequest(c, "image");
});

app.get("/api/gallery", (c) => {
  const offset = parseInt(c.req.query("offset") || "0", 10);
  const limit = parseInt(
    c.req.query("limit") || String(CONFIG.server.galleryPageSize),
    10,
  );
  const items = dbService.getLatest(offset, limit);

  return c.json({
    items,
    nextOffset: items.length === limit ? offset + limit : null,
  });
});

app.get("/api/raw", async (c) => {
  return handleScreenshotRequest(c, "redirect");
});

async function enqueueReloadTask(
  domain: string,
  domainUrl: string,
  width: number,
  height: number,
): Promise<string | null> {
  recentTriggerByDomain.set(domain, Date.now());
  try {
    await hatchet.events.push(CONFIG.server.screenshotEventName, {
      url: domainUrl,
      width,
      height,
    });
    return null;
  } catch (err) {
    recentTriggerByDomain.delete(domain);
    console.error("Hatchet trigger error:", err);
    return "Failed to enqueue regeneration task";
  }
}

app.get("/api/reload", async (c) => {
  const params = parseScreenshotParams(
    c.req.query("url"),
    c.req.query("width"),
    c.req.query("height"),
  );

  if (!params) {
    return c.json({ error: "URL is required" }, 400);
  }

  const { url, width, height } = params;

  if (!isValidScreenshotUrl(url)) {
    return c.json({ error: "Only HTTPS URLs are supported" }, 400);
  }

  const resolved = resolveScreenshotDomain(url);
  if (!resolved) {
    return c.json({ error: "Invalid URL" }, 400);
  }

  const { domain, domainUrl } = resolved;

  const existing = dbService.getByUrl(url, width, height);
  if (!existing) {
    return c.json({ error: "No cached image found for this URL" }, 404);
  }

  const cachedAge = Date.now() - new Date(existing.created_at).getTime();
  if (cachedAge < CONFIG.server.minReloadAgeMs) {
    const remainingDays = Math.ceil(
      (CONFIG.server.minReloadAgeMs - cachedAge) / (24 * 60 * 60 * 1000),
    );
    return c.json(
      {
        error: `Image is too recent to reload. Try again in ${remainingDays} day(s)`,
      },
      429,
    );
  }

  if (!(await checkSafety(domainUrl))) {
    return c.json({ error: "URL is not allowed" }, 403);
  }

  if (!(await checkRobotsTxt(domainUrl))) {
    return c.json({ error: "Blocked by robots.txt" }, 403);
  }

  const error = await enqueueReloadTask(domain, domainUrl, width, height);
  if (error) {
    return c.json({ error }, 500);
  }

  return c.json({ status: "queued", url: domainUrl, width, height });
});

console.log(`Server starting on port ${CONFIG.server.port}...`);

export default {
  port: CONFIG.server.port,
  fetch: app.fetch,
};

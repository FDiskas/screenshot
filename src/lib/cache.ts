import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG } from "../config";
import { siteKeyHost, toSiteKey, toSiteUrl } from "./site";

const CACHE_DIR = join(process.cwd(), ...CONFIG.cache.rootDir);

/** HTTP status of a successful capture. Files without a status suffix are successful captures. */
export const SUCCESS_STATUS = 200;

export interface ShotSpec {
  width: number;
  height: number;
  /** HTTP status of the capture; any value other than SUCCESS_STATUS means the stored image is a fallback placeholder. */
  status: number;
}

export interface ScreenshotMeta extends ShotSpec {
  createdAt: Date;
}

export interface DomainShot extends ShotSpec {
  domain: string;
  imagePath: string;
  createdAt: string;
}

const toWebPath = (filePath: string): string => {
  return filePath.replace(/\\/g, "/");
};

const listDirs = (dirPath: string): string[] => {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

const listFiles = (dirPath: string): string[] => {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
};

export const parseScreenshotMeta = (
  filename: string,
): ScreenshotMeta | undefined => {
  const match = filename.match(CONFIG.cache.filenameDatePattern);
  if (!match) {
    return undefined;
  }

  const token = match[1];
  const iso = `${token?.slice(0, 4)}-${token?.slice(4, 6)}-${token?.slice(6, 8)}T${token?.slice(9, 11)}:${token?.slice(11, 13)}:${token?.slice(13, 15)}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }

  const width = match[2]
    ? parseInt(match[2], 10)
    : CONFIG.screenshot.defaultWidth;
  const height = match[3]
    ? parseInt(match[3], 10)
    : CONFIG.screenshot.defaultHeight;
  const status = match[4] ? parseInt(match[4], 10) : SUCCESS_STATUS;

  return { createdAt: date, width, height, status };
};

const statusSuffix = (status: number): string => {
  return status === SUCCESS_STATUS ? "" : `-s${status}`;
};

export const maxAgeFor = (status: number): number => {
  return status === SUCCESS_STATUS
    ? CONFIG.cache.maxAgeMs
    : CONFIG.cache.failedMaxAgeMs;
};

export const isExpired = (
  shot: Pick<ScreenshotMeta, "createdAt" | "status">,
): boolean => {
  return Date.now() - shot.createdAt.getTime() > maxAgeFor(shot.status);
};

const removeEmptyParents = (startDir: string) => {
  const screenshotsRoot = CACHE_DIR;
  let current = startDir;

  while (current.startsWith(screenshotsRoot)) {
    const hasChildren =
      listDirs(current).length > 0 || listFiles(current).length > 0;
    if (hasChildren || current === screenshotsRoot) {
      break;
    }
    rmSync(current, { recursive: true, force: true });
    current = dirname(current);
  }
};

const encodeTimestamp = (date: Date): string => {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
};

export const cacheService = {
  getSiteKey: (url: string): string => {
    return toSiteKey(url);
  },

  getSiteUrl: (url: string): string => {
    return toSiteUrl(toSiteKey(url));
  },

  getTld: (domain: string): string => {
    const parts = siteKeyHost(domain).split(".").filter(Boolean);
    return parts[parts.length - 1] || CONFIG.cache.fallbackTld;
  },

  getDomainRelativeDir: (domain: string): string => {
    const tld = cacheService.getTld(domain);
    return join(tld, domain);
  },

  getPath: (domain: string, createdAt: Date, spec: ShotSpec): string => {
    const { width, height, status } = spec;
    const token = encodeTimestamp(createdAt);
    const unique = createHash("sha1")
      .update(`${domain}-${width}x${height}`)
      .digest("hex")
      .slice(0, 8);
    return join(
      cacheService.getDomainRelativeDir(domain),
      `${token}-${unique}-${width}x${height}${statusSuffix(status)}${CONFIG.cache.imageExtension}`,
    );
  },

  save: (url: string, spec: ShotSpec, buffer: Buffer): string => {
    const domain = cacheService.getSiteKey(url);
    const relativePath = cacheService.getPath(domain, new Date(), spec);
    const fullPath = join(CACHE_DIR, relativePath);

    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, buffer);

    return `/screenshots/${relativePath.replace(/\\/g, "/")}`;
  },

  getLatestForDomain: (
    domain: string,
    width?: number,
    height?: number,
  ): DomainShot | null => {
    const domainDir = join(
      CACHE_DIR,
      cacheService.getDomainRelativeDir(domain),
    );
    const files = listFiles(domainDir).filter((name) =>
      name.endsWith(CONFIG.cache.imageExtension),
    );
    const valid: { filename: string; meta: ScreenshotMeta }[] = [];

    for (const filename of files) {
      const meta = parseScreenshotMeta(filename);
      if (!meta) {
        rmSync(join(domainDir, filename), { force: true });
        continue;
      }
      if (isExpired(meta)) {
        rmSync(join(domainDir, filename), { force: true });
        continue;
      }
      if (width && height && (meta.width !== width || meta.height !== height)) {
        continue;
      }
      valid.push({ filename, meta });
    }

    if (valid.length === 0) {
      removeEmptyParents(domainDir);
      return null;
    }

    valid.sort(
      (a, b) => b.meta.createdAt.getTime() - a.meta.createdAt.getTime(),
    );
    const latest = valid[0];
    if (!latest) {
      return null;
    }

    return {
      domain,
      createdAt: latest.meta.createdAt.toISOString(),
      width: latest.meta.width,
      height: latest.meta.height,
      status: latest.meta.status,
      imagePath: `/screenshots/${toWebPath(join(cacheService.getDomainRelativeDir(domain), latest.filename))}`,
    };
  },

  listLatestByDomain: (offset = 0, limit = 9): DomainShot[] => {
    const tldDirs = listDirs(CACHE_DIR);
    const collected: DomainShot[] = [];

    for (const tld of tldDirs) {
      const tldPath = join(CACHE_DIR, tld);
      const domainDirs = listDirs(tldPath);
      for (const domain of domainDirs) {
        const latest = cacheService.getLatestForDomain(domain);
        if (latest) {
          collected.push(latest);
        }
      }
    }

    return collected
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
      .slice(offset, offset + limit);
  },

  cleanupExpired: (): { deleted: number } => {
    const tldDirs = listDirs(CACHE_DIR);
    let deleted = 0;

    for (const tld of tldDirs) {
      const tldPath = join(CACHE_DIR, tld);
      const domainDirs = listDirs(tldPath);
      for (const domain of domainDirs) {
        const domainDir = join(tldPath, domain);
        const files = listFiles(domainDir).filter((name) =>
          name.endsWith(CONFIG.cache.imageExtension),
        );
        for (const filename of files) {
          const filePath = join(domainDir, filename);
          const parsed = parseScreenshotMeta(filename);
          const createdAt = parsed?.createdAt ?? statSync(filePath).mtime;
          const status = parsed?.status ?? SUCCESS_STATUS;
          if (isExpired({ createdAt, status })) {
            rmSync(filePath, { force: true });
            deleted += 1;
          }
        }
        removeEmptyParents(domainDir);
      }
    }

    return { deleted };
  },

  purgeAll: () => {
    // Remove only contents, not CACHE_DIR itself. Deleting the directory root
    // fails with EBUSY when it is a Docker/bind mount (cannot unlink mount point).
    if (existsSync(CACHE_DIR)) {
      for (const name of readdirSync(CACHE_DIR)) {
        rmSync(join(CACHE_DIR, name), { recursive: true, force: true });
      }
    }
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(join(CACHE_DIR, ".gitkeep"), "");
  },

  getCacheDir: (): string => {
    return CACHE_DIR;
  },
};

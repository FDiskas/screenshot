import { createHash } from "node:crypto";
import { CONFIG } from "../config";
import { cacheService, type DomainShot } from "../lib/cache";
import { toSiteLabel, toSiteUrl } from "../lib/site";
import type { ScreenshotRecord } from "../types/screenshot";

const toSqlDate = (date: Date): string => {
  return date.toISOString().slice(0, 19).replace("T", " ");
};

const addOneMonth = (date: Date): Date => {
  const copy = new Date(date);
  copy.setMonth(copy.getMonth() + CONFIG.retention.months);
  return copy;
};

const toRecord = (shot: DomainShot): ScreenshotRecord => {
  const created = new Date(shot.createdAt);
  const idHex = createHash("sha1")
    .update(`${shot.domain}-${shot.createdAt}`)
    .digest("hex")
    .slice(0, 8);

  return {
    id: parseInt(idHex, 16),
    url: toSiteUrl(shot.domain),
    domain: toSiteLabel(shot.domain),
    status: shot.status,
    image_path: shot.imagePath,
    created_at: toSqlDate(created),
    expires_at: toSqlDate(addOneMonth(created)),
  };
};

export const dbService = {
  getLatest: (offset = 0, limit = 9): ScreenshotRecord[] => {
    return cacheService.listLatestByDomain(offset, limit).map(toRecord);
  },

  getByUrl: (
    url: string,
    width?: number,
    height?: number,
  ): ScreenshotRecord | undefined => {
    const domain = cacheService.getSiteKey(url);
    const latest = cacheService.getLatestForDomain(domain, width, height);
    return latest ? toRecord(latest) : undefined;
  },

  cleanup: () => {
    return cacheService.cleanupExpired();
  },

  purgeAll: () => {
    cacheService.purgeAll();
  },
};

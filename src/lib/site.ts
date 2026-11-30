import { CONFIG } from "../config";

/**
 * A site key names what one screenshot shows: the hostname, plus the kept path
 * segments on a path-scoped site (see CONFIG.screenshot.pathScopedSites).
 * It doubles as the cache directory name, so the separator must be file-system safe.
 */
const SITE_KEY_SEPARATOR = "~";
const PATH_SEGMENT_PATTERN = /^[\w@-][\w@.-]*$/;
const WILDCARD_PREFIX = "*.";

const matchesHost = (hostPattern: string, hostname: string): boolean => {
  return hostPattern.startsWith(WILDCARD_PREFIX)
    ? hostname.endsWith(hostPattern.slice(WILDCARD_PREFIX.length - 1))
    : hostname === hostPattern;
};

const findKeptSegments = (hostname: string, pathname: string): string[] => {
  const rule = CONFIG.screenshot.pathScopedSites.find((site) =>
    matchesHost(site.host, hostname),
  );
  const keptPath = rule ? pathname.match(rule.path)?.[0] : undefined;
  const segments = keptPath?.split("/").filter(Boolean) ?? [];
  const isSafe = segments.every((segment) =>
    PATH_SEGMENT_PATTERN.test(segment),
  );
  return isSafe ? segments : [];
};

const splitSiteKey = (siteKey: string): string[] => {
  return siteKey.split(SITE_KEY_SEPARATOR);
};

export const toSiteKey = (url: string): string => {
  const { hostname, pathname } = new URL(url);
  const host = hostname.toLowerCase();
  return [host, ...findKeptSegments(host, pathname)].join(SITE_KEY_SEPARATOR);
};

export const siteKeyHost = (siteKey: string): string => {
  return splitSiteKey(siteKey)[0] ?? siteKey;
};

/** Human-readable form of a site key, e.g. `user.github.io/repo`. */
export const toSiteLabel = (siteKey: string): string => {
  return splitSiteKey(siteKey).join("/");
};

export const toSiteUrl = (siteKey: string): string => {
  return `https://${toSiteLabel(siteKey)}`;
};

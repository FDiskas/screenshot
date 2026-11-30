import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { basename } from "node:path";
import { CONFIG } from "../src/config";
import {
  cacheService,
  isExpired,
  maxAgeFor,
  parseScreenshotMeta,
  SUCCESS_STATUS,
} from "../src/lib/cache";
import { checkSafety } from "../src/lib/safety";

// Mock fetch globally using spyOn
const fetchSpy = spyOn(globalThis, "fetch");

afterEach(() => {
  fetchSpy.mockClear(); // Reset call history
});

describe("Safety Check", () => {
  it("should return true if status is false (safe)", async () => {
    fetchSpy.mockResolvedValue(
      Response.json({ url: "google.com", status: false }),
    );

    const isSafe = await checkSafety("https://google.com");
    expect(isSafe).toBe(true);
  });

  it("should return false if status is true (unsafe)", async () => {
    fetchSpy.mockResolvedValue(
      Response.json({ url: "malware.com", status: true }),
    );

    const isSafe = await checkSafety("https://malware.com");
    expect(isSafe).toBe(false);
  });
});

describe("Cache Service", () => {
  it("should extract domain correctly", () => {
    expect(cacheService.getSiteKey("https://google.com/search?q=test")).toBe(
      "google.com",
    );
    expect(cacheService.getSiteKey("https://sub.domain.co.uk/page")).toBe(
      "sub.domain.co.uk",
    );
  });

  const capturedAt = new Date("2026-04-07T00:00:00Z");
  const successfulShot = { width: 1920, height: 1080, status: SUCCESS_STATUS };

  it("should store a project site under its host's TLD", () => {
    const path = cacheService.getPath(
      "fdiskas.github.io~kid-safe",
      capturedAt,
      successfulShot,
    );
    expect(path.replace(/\\/g, "/")).toStartWith(
      "io/fdiskas.github.io~kid-safe/",
    );
  });

  it("should generate correct relative path", () => {
    const path = cacheService.getPath(
      "example.com",
      capturedAt,
      successfulShot,
    );
    expect(path).toContain("example.com");
    expect(path).toMatch(/-1920x1080\.png$/);
  });

  it("should be deterministic", () => {
    const date = new Date();
    const spec = { width: 1280, height: 720, status: SUCCESS_STATUS };
    const path1 = cacheService.getPath("google.com", date, spec);
    const path2 = cacheService.getPath("google.com", date, spec);
    expect(path1).toBe(path2);
  });

  it("should append the status to the filename of a failed capture", () => {
    const path = cacheService.getPath("example.com", capturedAt, {
      ...successfulShot,
      status: 404,
    });
    expect(path).toMatch(/-1920x1080-s404\.png$/);
  });

  it("should store a failed capture under a filename that parses back to its status", () => {
    const path = cacheService.getPath("example.com", capturedAt, {
      ...successfulShot,
      status: 495,
    });
    const filename = basename(path);
    expect(parseScreenshotMeta(filename)?.status).toBe(495);
  });
});

describe("Metadata Parsing", () => {
  it("should parse valid screenshot filename", () => {
    const filename = "20260407T000000Z-abcdef12-1920x1080.png";
    const meta = parseScreenshotMeta(filename);
    expect(meta).toBeDefined();
    expect(meta?.createdAt.toISOString()).toBe("2026-04-07T00:00:00.000Z");
    expect(meta?.width).toBe(1920);
    expect(meta?.height).toBe(1080);
  });

  it("should treat a filename without status as a successful capture", () => {
    const meta = parseScreenshotMeta("20260407T000000Z-abcdef12-1920x1080.png");
    expect(meta?.status).toBe(SUCCESS_STATUS);
  });

  it("should parse the status of a failed capture", () => {
    const meta = parseScreenshotMeta(
      "20260407T000000Z-abcdef12-480x270-s404.png",
    );
    expect(meta?.status).toBe(404);
  });

  it("should reject a status suffix that is not three digits", () => {
    expect(
      parseScreenshotMeta("20260407T000000Z-abcdef12-480x270-s40.png"),
    ).toBeUndefined();
  });

  it("should return undefined for invalid filename format", () => {
    expect(parseScreenshotMeta("invalid.png")).toBeUndefined();
    expect(parseScreenshotMeta("2026-04-07-abcd.png")).toBeUndefined();
  });
});

describe("Expiration Logic", () => {
  const FAILED_STATUS = 404;
  const ONE_SECOND_MS = 1000;
  const capturedAgo = (ms: number) => new Date(Date.now() - ms);

  it("should not be expired if within maxAgeMs", () => {
    expect(isExpired({ createdAt: new Date(), status: SUCCESS_STATUS })).toBe(
      false,
    );
  });

  it("should be expired if older than maxAgeMs", () => {
    const createdAt = capturedAgo(CONFIG.cache.maxAgeMs + ONE_SECOND_MS);
    expect(isExpired({ createdAt, status: SUCCESS_STATUS })).toBe(true);
  });

  it("should keep a successful capture that is older than the failed-capture age", () => {
    const createdAt = capturedAgo(CONFIG.cache.failedMaxAgeMs + ONE_SECOND_MS);
    expect(isExpired({ createdAt, status: SUCCESS_STATUS })).toBe(false);
  });

  it("should keep a failed capture within failedMaxAgeMs", () => {
    const createdAt = capturedAgo(CONFIG.cache.failedMaxAgeMs - ONE_SECOND_MS);
    expect(isExpired({ createdAt, status: FAILED_STATUS })).toBe(false);
  });

  it("should expire a failed capture after failedMaxAgeMs so it is retried", () => {
    const createdAt = capturedAgo(CONFIG.cache.failedMaxAgeMs + ONE_SECOND_MS);
    expect(isExpired({ createdAt, status: FAILED_STATUS })).toBe(true);
  });
});

describe("maxAgeFor", () => {
  it("should keep successful captures for maxAgeMs", () => {
    expect(maxAgeFor(SUCCESS_STATUS)).toBe(CONFIG.cache.maxAgeMs);
  });

  it("should keep failed captures for failedMaxAgeMs", () => {
    expect(maxAgeFor(504)).toBe(CONFIG.cache.failedMaxAgeMs);
  });
});

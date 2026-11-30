import { describe, expect, it } from "bun:test";
import {
  siteKeyHost,
  toSiteKey,
  toSiteLabel,
  toSiteUrl,
} from "../src/lib/site";

describe("toSiteKey", () => {
  it("uses the bare hostname for a regular site", () => {
    expect(toSiteKey("https://Example.com/some/page?q=1")).toBe("example.com");
  });

  it("keeps the project segment of a GitHub Pages project site", () => {
    expect(toSiteKey("https://fdiskas.github.io/kid-safe/")).toBe(
      "fdiskas.github.io~kid-safe",
    );
  });

  it("drops deeper GitHub Pages paths beyond the project", () => {
    expect(toSiteKey("https://fdiskas.github.io/kid-safe/docs/a.html")).toBe(
      "fdiskas.github.io~kid-safe",
    );
  });

  it("uses the bare hostname for a GitHub Pages user site root", () => {
    expect(toSiteKey("https://fdiskas.github.io/")).toBe("fdiskas.github.io");
  });

  it("does not treat github.io itself as a project host", () => {
    expect(toSiteKey("https://github.io/kid-safe")).toBe("github.io");
  });

  it("keeps the package path of an npm package", () => {
    expect(toSiteKey("https://www.npmjs.com/package/sonic-boom-mcp")).toBe(
      "www.npmjs.com~package~sonic-boom-mcp",
    );
  });

  it("keeps the scope of a scoped npm package", () => {
    expect(toSiteKey("https://www.npmjs.com/package/@scope/name/v/1.0.0")).toBe(
      "www.npmjs.com~package~@scope~name",
    );
  });

  it("uses the bare hostname when the path does not match the site rule", () => {
    expect(toSiteKey("https://www.npmjs.com/search?q=boom")).toBe(
      "www.npmjs.com",
    );
  });

  it("falls back to the bare hostname for unsafe path segments", () => {
    expect(toSiteKey("https://fdiskas.github.io/%E2%9C%93/")).toBe(
      "fdiskas.github.io",
    );
  });
});

describe("site key conversions", () => {
  const projectKey = "fdiskas.github.io~kid-safe";

  it("builds the capture URL from a project site key", () => {
    expect(toSiteUrl(projectKey)).toBe("https://fdiskas.github.io/kid-safe");
  });

  it("builds the capture URL from a bare hostname key", () => {
    expect(toSiteUrl("example.com")).toBe("https://example.com");
  });

  it("labels a site key as host and path", () => {
    expect(toSiteLabel("www.npmjs.com~package~sonic-boom-mcp")).toBe(
      "www.npmjs.com/package/sonic-boom-mcp",
    );
  });

  it("extracts the hostname from a site key", () => {
    expect(siteKeyHost(projectKey)).toBe("fdiskas.github.io");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { INDEXABLE_PATHS, jsonLdText, organizationJsonLd, pageMetadata, SITE_URL, softwareJsonLd } from "@/lib/seo";

const appDir = path.join(__dirname, "..", "app");
const read = (file: string) => readFileSync(path.join(appDir, file), "utf8");

describe("sitemap and robots", () => {
  it("lists exactly the public pages, once, on the site's own address", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(urls).toEqual([SITE_URL, ...INDEXABLE_PATHS.filter((p) => p !== "/").map((p) => `${SITE_URL}${p}`)]);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.some((url) => url.includes("dashboard") || url.includes("login"))).toBe(false);
  });

  it("points crawlers at the sitemap and keeps them out of the dashboard", () => {
    const result = robots();
    expect(result.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
    const rule = Array.isArray(result.rules) ? result.rules[0]! : result.rules;
    expect(rule.userAgent).toBe("*");
    expect(rule.allow).toBe("/");
    expect(rule.disallow).toEqual(expect.arrayContaining(["/dashboard/", "/api/"]));
  });
});

describe("pageMetadata", () => {
  it("gives a page one canonical address and matching sharing previews", () => {
    const meta = pageMetadata({ title: "T | Wails Anticheat", description: "D", path: "/docs" });
    expect(meta.alternates?.canonical).toBe("/docs");
    expect(meta.openGraph).toMatchObject({ title: "T | Wails Anticheat", description: "D", url: "/docs" });
    expect(meta.twitter).toMatchObject({ title: "T | Wails Anticheat", description: "D" });
  });

  it("is used by every page the sitemap lists", () => {
    const sources: Record<string, string> = {
      "/": read("page.tsx"),
      "/docs": read("docs/layout.tsx"),
      "/transparency": read("transparency/page.tsx"),
      "/privacy": read("privacy/page.tsx"),
      "/tos": read("tos/page.tsx"),
    };
    for (const path of INDEXABLE_PATHS) {
      expect(sources[path], path).toContain(`path: "${path}"`);
    }
  });

  it("keeps login and sign-up out of search results", () => {
    for (const file of ["login/layout.tsx", "register/layout.tsx"]) {
      expect(read(file)).toMatch(/robots: \{ index: false, follow: false \}/);
    }
  });
});

describe("structured data", () => {
  it("describes the organisation and the software with absolute addresses", () => {
    expect(organizationJsonLd()).toMatchObject({ "@type": "Organization", url: SITE_URL });
    expect(organizationJsonLd().logo.startsWith(SITE_URL)).toBe(true);
    expect(softwareJsonLd()).toMatchObject({ "@type": "SoftwareApplication", applicationCategory: "SecurityApplication" });
  });

  it("cannot be used to close the script tag", () => {
    const text = jsonLdText({ name: "</script><script>alert(1)</script>" });
    expect(text).not.toContain("</script>");
    expect(JSON.parse(text).name).toBe("</script><script>alert(1)</script>");
  });
});

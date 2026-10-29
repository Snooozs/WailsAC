import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { faqPlainText, LANDING_COPY } from "@/components/landing/copy";
import {
  faqJsonLd,
  INDEXABLE_PATHS,
  jsonLdText,
  LANGUAGE_VERSIONS,
  organizationJsonLd,
  pageMetadata,
  SITE_URL,
  softwareJsonLd,
} from "@/lib/seo";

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
      "/de": read("de/page.tsx"),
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

describe("language versions", () => {
  it("names every version of a page on every version, in the metadata and the sitemap", () => {
    for (const [path, versions] of Object.entries(LANGUAGE_VERSIONS)) {
      expect(Object.values(versions), path).toContain(path);
      expect(LANGUAGE_VERSIONS[versions.en!], path).toEqual(versions);
      const entry = sitemap().find((item) => item.url === (path === "/" ? SITE_URL : `${SITE_URL}${path}`));
      expect(entry?.alternates?.languages, path).toEqual({ en: SITE_URL, de: `${SITE_URL}/de` });
    }
    const meta = pageMetadata({ title: "T", description: "D", path: "/de", languages: LANGUAGE_VERSIONS["/de"] });
    expect(meta.alternates?.canonical).toBe("/de");
    expect(meta.alternates?.languages).toEqual({ en: "/", de: "/de", "x-default": "/" });
  });

  it("serves both home pages through the same component", () => {
    expect(read("page.tsx")).toContain('<LandingPage lang="en" />');
    expect(read("de/page.tsx")).toContain('<LandingPage lang="de" />');
  });

  it("asks the same questions in both languages", () => {
    const en = LANDING_COPY.en.faq;
    const de = LANDING_COPY.de.faq;
    expect(de).toHaveLength(en.length);
    de.forEach((entry, index) => {
      expect(entry.steps?.length ?? 0).toBe(en[index]!.steps?.length ?? 0);
      expect(Boolean(entry.serverCfg)).toBe(Boolean(en[index]!.serverCfg));
    });
  });
});

describe("structured data", () => {
  it("lists every FAQ answer as plain text", () => {
    for (const lang of ["en", "de"] as const) {
      const data = faqJsonLd(LANDING_COPY[lang].faq, lang);
      expect(data.mainEntity).toHaveLength(LANDING_COPY[lang].faq.length);
      for (const question of data.mainEntity) {
        expect(question.acceptedAnswer.text).not.toContain("`");
        expect(question.acceptedAnswer.text.length).toBeGreaterThan(10);
      }
    }
    expect(faqPlainText({ question: "Q", paragraphs: ["Run `a`."], steps: ["One", "Two"] })).toBe("Run a. 1. One 2. Two");
  });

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

import type { MetadataRoute } from "next";

import { INDEXABLE_PATHS, LANGUAGE_VERSIONS, SITE_URL } from "@/lib/seo";

const absolute = (path: string) => (path === "/" ? SITE_URL : `${SITE_URL}${path}`);

export default function sitemap(): MetadataRoute.Sitemap {
  return INDEXABLE_PATHS.map((path) => {
    const versions = LANGUAGE_VERSIONS[path];
    return {
      url: absolute(path),
      priority: path === "/" || path === "/de" ? 1 : 0.6,
      ...(versions
        ? { alternates: { languages: Object.fromEntries(Object.entries(versions).map(([lang, href]) => [lang, absolute(href!)])) } }
        : {}),
    };
  });
}

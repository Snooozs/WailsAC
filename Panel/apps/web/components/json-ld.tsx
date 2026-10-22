import { jsonLdText } from "@/lib/seo";

/** Structured data for search engines. A JSON block is data, not script, so the page's CSP does not apply to it. */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}

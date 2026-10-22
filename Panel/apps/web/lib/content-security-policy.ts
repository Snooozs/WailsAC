const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

/** The Globe page's map: the CARTO style and its vector tiles, glyphs and sprite, and NASA's Blue Marble
 * tiles. MapLibre fetches all of them (tiles and sprite become images through createImageBitmap), so
 * they belong to connect-src only and img-src stays closed to third parties. */
const GLOBE_MAP_HOSTS = ["https://basemaps.cartocdn.com", "https://tiles.basemaps.cartocdn.com", "https://gibs.earthdata.nasa.gov"];

/** Content-Security-Policy for document responses. Scripts run only with the per-request nonce or
 * from this origin. The earlier policy allowed 'unsafe-inline' in production, which let any HTML or
 * URL injection run script with the logged-in admin's rights. 'unsafe-eval' stays for the dev
 * server only. Styles keep 'unsafe-inline' because React and the UI kit set style attributes. */
export function buildContentSecurityPolicy(nonce: string, isDevelopment: boolean): string {
  const apiOrigin = new URL(apiUrl).origin;
  const wsOrigin = apiOrigin.replace(/^http/, "ws");
  const scriptSources = ["'self'", `'nonce-${nonce}'`];
  if (isDevelopment) scriptSources.push("'unsafe-eval'");

  return [
    "default-src 'self'",
    "base-uri 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://cdn.discordapp.com https://docs.fivem.net ${apiOrigin}`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} ${wsOrigin} ${GLOBE_MAP_HOSTS.join(" ")}`,
    `media-src 'self' blob: ${apiOrigin}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

/** A fresh, unguessable nonce per response. Base64 of 16 random bytes, as the CSP syntax requires. */
export function createCspNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
}

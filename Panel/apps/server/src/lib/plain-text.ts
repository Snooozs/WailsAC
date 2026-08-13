/** New user-authored panel text may never contain HTML tag delimiters. */
export function containsNoHtmlMarkup(value: string): boolean {
  return !/[<>]/.test(value);
}

/**
 * Defense in depth for rows created before the write-side validation existed. Full-width angle
 * brackets remain readable to staff but cannot become markup even if a future view accidentally
 * switches from React text interpolation to an HTML renderer.
 */
export function neutralizeHtmlMarkup(value: string): string {
  return value.replaceAll("<", "\uFF1C").replaceAll(">", "\uFF1E");
}

import { notFound } from "next/navigation";

/** Map was retired; keep a stable 404 for old bookmarks while the large tile assets are removed
 * separately during the next storage cleanup window. */
export default function RetiredMapPage(): never {
  notFound();
}

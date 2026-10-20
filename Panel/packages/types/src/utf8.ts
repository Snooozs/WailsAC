/** server.lua measures every string it validates with Lua's `#`, which counts UTF-8 bytes, while
 * JavaScript's `.length` counts UTF-16 code units. A value that is short in one is not short in
 * the other, and the resource discards a whole snapshot over a single overlong string. */

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function fitsUtf8Bytes(value: string, maxBytes: number): boolean {
  return utf8ByteLength(value) <= maxBytes;
}

/** Longest prefix that fits in `maxBytes` UTF-8 bytes, cut on a code point boundary: never inside a
 * multi-byte character and never between the halves of a surrogate pair. */
export function truncateUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let index = 0;
  while (index < value.length) {
    const unit = value.charCodeAt(index);
    let width = 3;
    let units = 1;
    if (unit < 0x80) {
      width = 1;
    } else if (unit < 0x800) {
      width = 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        width = 4;
        units = 2;
      }
    }
    if (bytes + width > maxBytes) break;
    bytes += width;
    index += units;
  }
  return index === value.length ? value : value.slice(0, index);
}

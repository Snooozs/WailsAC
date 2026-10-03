import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";

/**
 * Country of a server IP, from the bundled CC0 dataset @ip-location-db/geo-whois-asn-country.
 * Offline on purpose: customer server IPs never go to a third-party lookup service. Whois country
 * is where the network is registered, which for a game server is the hosting location, not
 * necessarily the language of its community (owner's choice, 2026-10-03).
 */
type Table = { starts: Float64Array | BigUint64Array; ends: Float64Array | BigUint64Array; codes: Uint16Array };

const DATA_PACKAGE = "@ip-location-db/geo-whois-asn-country";
const cache = new Map<string, string | null>();
const tables: Partial<Record<4 | 6, Promise<Table | null>>> = {};

async function loadTable(family: 4 | 6): Promise<Table | null> {
  try {
    const dir = path.dirname(require.resolve(`${DATA_PACKAGE}/package.json`));
    const csv = await readFile(path.join(dir, `geo-whois-asn-country-ipv${family}-num.csv`), "utf8");
    const lines = csv.split("\n").filter(Boolean);
    // IPv6 ranges are compared on their upper 64 bits: allocations are /64 or larger, so a whole
    // range shares its prefix and BigUint64Array keeps the table small.
    const starts = family === 4 ? new Float64Array(lines.length) : new BigUint64Array(lines.length);
    const ends = family === 4 ? new Float64Array(lines.length) : new BigUint64Array(lines.length);
    const codes = new Uint16Array(lines.length);
    lines.forEach((line, i) => {
      const [start = "", end = "", code = ""] = line.split(",");
      if (family === 4) {
        (starts as Float64Array)[i] = Number(start);
        (ends as Float64Array)[i] = Number(end);
      } else {
        (starts as BigUint64Array)[i] = BigInt(start) >> 64n;
        (ends as BigUint64Array)[i] = BigInt(end) >> 64n;
      }
      codes[i] = code.length === 2 ? (code.charCodeAt(0) << 8) | code.charCodeAt(1) : 0;
    });
    return { starts, ends, codes };
  } catch (error) {
    console.error("[server-country] could not load the country table", error instanceof Error ? error.message : error);
    return null;
  }
}

function ipv4Number(ip: string): number {
  return ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

function ipv6High(ip: string): bigint {
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return groups.slice(0, 4).reduce((value, group) => (value << 16n) | BigInt(parseInt(group || "0", 16)), 0n);
}

// Private, loopback, CGNAT, link-local, documentation, benchmarking, multicast and reserved space.
// Whois data still files some of these under a registry's country (203.0.113.0/24 comes back AU).
const RESERVED_IPV4: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
];

function isReservedIpv4(value: number): boolean {
  return RESERVED_IPV4.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(ipv4Number(base) / 2 ** (32 - bits)));
}

function isReservedIpv6(high: bigint): boolean {
  const top16 = high >> 48n;
  return high === 0n // ::, ::1 and other zero-prefixed space
    || (top16 & 0xfe00n) === 0xfc00n // fc00::/7 unique local
    || (top16 & 0xffc0n) === 0xfe80n // fe80::/10 link-local
    || top16 >= 0xff00n // ff00::/8 multicast
    || high >> 32n === 0x20010db8n; // 2001:db8::/32 documentation
}

function search(table: Table, value: number | bigint): string | null {
  let low = 0;
  let high = table.starts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (value < table.starts[mid]!) high = mid - 1;
    else if (value > table.ends[mid]!) low = mid + 1;
    else {
      const code = table.codes[mid]!;
      return code ? String.fromCharCode(code >> 8, code & 0xff) : null;
    }
  }
  return null;
}

/** ISO 3166 alpha-2 code, or null for private, unknown or malformed addresses. */
export async function serverCountry(ip: string | null | undefined): Promise<string | null> {
  if (!ip) return null;
  const address = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  if (cache.has(address)) return cache.get(address)!;
  const family = isIP(address);
  if (family !== 4 && family !== 6) return null;
  const value = family === 4 ? ipv4Number(address) : ipv6High(address);
  if (typeof value === "number" ? isReservedIpv4(value) : isReservedIpv6(value)) return null;
  const table = await (tables[family] ??= loadTable(family));
  if (!table) {
    delete tables[family]; // retry on the next ban instead of staying flagless until a restart
    return null;
  }
  const country = search(table, value);
  if (cache.size >= 1_000) cache.clear();
  cache.set(address, country);
  return country;
}

// English adjectives for the countries FiveM servers are commonly hosted in. Anything else falls
// back to "Server in <country name>".
const COUNTRY_ADJECTIVES: Record<string, string> = {
  AE: "Emirati", AR: "Argentine", AT: "Austrian", AU: "Australian", BE: "Belgian", BG: "Bulgarian",
  BR: "Brazilian", CA: "Canadian", CH: "Swiss", CL: "Chilean", CN: "Chinese", CO: "Colombian",
  CZ: "Czech", DE: "German", DK: "Danish", EE: "Estonian", EG: "Egyptian", ES: "Spanish",
  FI: "Finnish", FR: "French", GB: "British", GR: "Greek", HK: "Hong Kong", HR: "Croatian",
  HU: "Hungarian", ID: "Indonesian", IE: "Irish", IL: "Israeli", IN: "Indian", IS: "Icelandic",
  IT: "Italian", JP: "Japanese", KR: "Korean", LT: "Lithuanian", LU: "Luxembourgish", LV: "Latvian",
  MA: "Moroccan", MD: "Moldovan", MX: "Mexican", MY: "Malaysian", NL: "Dutch", NO: "Norwegian",
  NZ: "New Zealand", PE: "Peruvian", PH: "Filipino", PK: "Pakistani", PL: "Polish", PT: "Portuguese",
  RO: "Romanian", RS: "Serbian", RU: "Russian", SA: "Saudi", SE: "Swedish", SG: "Singaporean",
  SI: "Slovenian", SK: "Slovak", TH: "Thai", TN: "Tunisian", TR: "Turkish", TW: "Taiwanese",
  UA: "Ukrainian", US: "American", VN: "Vietnamese", ZA: "South African",
};

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** "a 🇩🇪 German Server", "an 🇺🇸 American Server", "a 🇧🇷 Server in Brazil", or null. */
export function serverCountryPhrase(code: string | null): string | null {
  const flag = countryFlag(code);
  if (!flag || !code) return null;
  const adjective = COUNTRY_ADJECTIVES[code];
  if (adjective) return `${/^[AEIOU]/.test(adjective) ? "an" : "a"} ${flag} ${adjective} Server`;
  let name: string | undefined;
  try {
    name = regionNames.of(code);
  } catch {
    name = undefined;
  }
  return name && name !== code ? `a ${flag} Server in ${name}` : `a ${flag} Server`;
}

/** Regional-indicator flag emoji, which Discord renders as the country's flag. */
export function countryFlag(code: string | null): string | null {
  if (!code || !/^[A-Z]{2}$/.test(code)) return null;
  return String.fromCodePoint(...[...code].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

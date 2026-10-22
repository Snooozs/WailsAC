import { ALLOWED_COUNTRIES_SETTING_MIN_VERSION, supportsAllowedCountries } from "@/lib/types";

export const COUNTRIES_URL = "/globe/countries.geojson";

export function flagSrc(code: string): string {
  return `/globe/flags/${code.toLowerCase()}.svg`;
}

let displayNames: Intl.DisplayNames | null | undefined;

/** English country name for an ISO 3166-1 alpha-2 code; the code itself when the runtime does not know it. */
export function countryName(code: string): string {
  if (displayNames === undefined) {
    try {
      displayNames = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      displayNames = null;
    }
  }
  try {
    const name = displayNames?.of(code);
    return name && name !== code && name !== "Unknown Region" ? name : code;
  } catch {
    return code;
  }
}

export function sameCountrySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((code) => b.has(code));
}

/** The draft with one country added or taken off, plus whether it was added. */
export function toggleCountry(draft: ReadonlySet<string>, code: string): { next: Set<string>; added: boolean } {
  const next = new Set(draft);
  if (next.delete(code)) return { next, added: false };
  next.add(code);
  return { next, added: true };
}

export function byName(codes: Iterable<string>): string[] {
  return [...codes].sort((a, b) => countryName(a).localeCompare(countryName(b)));
}

export type ConfirmCopy = {
  title: string;
  lead: string;
  risk: string | null;
  versionNotice: string | null;
};

/** What the save confirmation says. It names the effect and its limits, never how a country is found. */
export function confirmCopy(draft: ReadonlySet<string>, serverVersion: string | null | undefined): ConfirmCopy {
  if (draft.size === 0) {
    return {
      title: "Remove the country restriction?",
      lead: "Players from every country will be able to join this server again.",
      risk: null,
      versionNotice: null,
    };
  }
  return {
    title: "Save allowed countries?",
    lead: "Only players from the countries you selected will be able to join this server.",
    risk:
      "Players from every other country, the greyed-out ones on the map, will not be able to join. "
      + "Members of a Bypass group are not affected, and a player whose country cannot be determined is let in. "
      + "Players who are travelling or who connect through another country can be blocked by mistake.",
    versionNotice: supportsAllowedCountries(serverVersion)
      ? null
      : `This server runs ${serverVersion ? `Wails ${serverVersion}` : "an unknown Wails version"}. The restriction becomes active from version ${ALLOWED_COUNTRIES_SETTING_MIN_VERSION}; until then nobody is blocked.`,
  };
}

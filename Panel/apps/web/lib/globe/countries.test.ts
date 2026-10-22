import { describe, expect, it } from "vitest";

import { ALLOWED_COUNTRIES_SETTING_MIN_VERSION } from "@/lib/types";

import { byName, confirmCopy, countryName, flagSrc, sameCountrySet, toggleCountry } from "./countries";

describe("country helpers", () => {
  it("names a country in English and falls back to the code", () => {
    expect(countryName("DE")).toBe("Germany");
    expect(countryName("US")).toBe("United States");
    expect(countryName("ZZ")).toBe("ZZ");
    expect(countryName("not a code")).toBe("not a code");
  });

  it("points to the flag shipped with the app", () => {
    expect(flagSrc("DE")).toBe("/globe/flags/de.svg");
  });

  it("sorts by the shown name, not by the code", () => {
    expect(byName(["US", "AT", "DE", "CH"])).toEqual(["AT", "DE", "CH", "US"].sort((a, b) => countryName(a).localeCompare(countryName(b))));
    expect(byName(new Set(["TR", "DE"]))).toEqual(["DE", "TR"]);
  });
});

describe("toggleCountry", () => {
  it("adds a country and reports it, then takes it off again", () => {
    const empty = new Set<string>();
    const added = toggleCountry(empty, "DE");
    expect(added.added).toBe(true);
    expect([...added.next]).toEqual(["DE"]);
    const removed = toggleCountry(added.next, "DE");
    expect(removed.added).toBe(false);
    expect(removed.next.size).toBe(0);
  });

  it("never changes the draft it was given", () => {
    const draft = new Set(["DE"]);
    toggleCountry(draft, "AT");
    toggleCountry(draft, "DE");
    expect([...draft]).toEqual(["DE"]);
  });
});

describe("sameCountrySet", () => {
  it("compares content, not order or identity", () => {
    expect(sameCountrySet(new Set(["DE", "AT"]), new Set(["AT", "DE"]))).toBe(true);
    expect(sameCountrySet(new Set(["DE"]), new Set(["DE", "AT"]))).toBe(false);
    expect(sameCountrySet(new Set(["DE"]), new Set(["AT"]))).toBe(false);
    expect(sameCountrySet(new Set(), new Set())).toBe(true);
  });
});

describe("confirmCopy", () => {
  it("asks to lift the restriction when nothing is selected, with no warning", () => {
    const copy = confirmCopy(new Set(), "0.5.0");
    expect(copy.title).toBe("Remove the country restriction?");
    expect(copy.risk).toBeNull();
    expect(copy.versionNotice).toBeNull();
  });

  it("warns that players from other countries cannot join and names the exemptions", () => {
    const copy = confirmCopy(new Set(["DE"]), ALLOWED_COUNTRIES_SETTING_MIN_VERSION);
    expect(copy.risk).toMatch(/will not be able to join/);
    expect(copy.risk).toMatch(/Bypass group/);
    expect(copy.risk).toMatch(/cannot be determined is let in/);
    expect(copy.versionNotice).toBeNull();
  });

  it("says plainly when the server's resource is too old to enforce it", () => {
    const old = confirmCopy(new Set(["DE"]), "0.1.0");
    expect(old.versionNotice).toContain("Wails 0.1.0");
    expect(old.versionNotice).toContain(ALLOWED_COUNTRIES_SETTING_MIN_VERSION);
    expect(old.versionNotice).toMatch(/nobody is blocked/);
    expect(confirmCopy(new Set(["DE"]), null).versionNotice).toContain("unknown Wails version");
    expect(confirmCopy(new Set(["DE"]), undefined).versionNotice).not.toBeNull();
  });

  it("describes the effect and never how a country is found", () => {
    for (const copy of [confirmCopy(new Set(["DE"]), "0.0.1"), confirmCopy(new Set(), "0.0.1")]) {
      const text = [copy.title, copy.lead, copy.risk, copy.versionNotice].filter(Boolean).join(" ");
      expect(text).not.toMatch(/\bIP\b|geo|database|lookup|detect|address/i);
    }
  });
});

import { describe, expect, it } from "vitest";

import { countryFlag, serverCountry, serverCountryPhrase } from "./server-country.js";

describe("server country", () => {
  it("resolves public IPv4 and IPv6 addresses from the bundled table", async () => {
    expect(await serverCountry("8.8.8.8")).toBe("US");
    expect(await serverCountry("::ffff:8.8.8.8")).toBe("US");
    expect(await serverCountry("2001:4860:4860::8888")).toBe("US");
  });

  it("has no country for private, reserved or malformed addresses", async () => {
    for (const ip of [
      "127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.1.10", "100.64.0.1", "203.0.113.10", "198.51.100.7",
      "::1", "fd00::1", "fe80::1", "2001:db8::1", "not-an-ip", "", null,
    ]) {
      expect(await serverCountry(ip)).toBeNull();
    }
  });

  it("turns a country code into its flag and nothing else into one", () => {
    expect(countryFlag("DE")).toBe("🇩🇪");
    expect(countryFlag("US")).toBe("🇺🇸");
    expect(countryFlag(null)).toBeNull();
    expect(countryFlag("de")).toBeNull();
    expect(countryFlag("DEU")).toBeNull();
  });
  it("phrases the country as an adjective, with the right article", () => {
    expect(serverCountryPhrase("DE")).toBe("a 🇩🇪 German Server");
    expect(serverCountryPhrase("US")).toBe("an 🇺🇸 American Server");
    expect(serverCountryPhrase("AT")).toBe("an 🇦🇹 Austrian Server");
    expect(serverCountryPhrase("KE")).toBe("a 🇰🇪 Server in Kenya");
    expect(serverCountryPhrase(null)).toBeNull();
  });
});
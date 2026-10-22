import { afterEach, describe, expect, it } from "vitest";
import { GLOBE_BLUR_OFFSET_KM, GLOBE_BLUR_RADIUS_KM } from "@wails/types";
import { blurPoint, lookupGeo, parseIp, setGeoReadersForTests } from "./geo.js";

function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

describe("parseIp", () => {
  it("accepts every shape a roster or an endpoint hands over", () => {
    expect(parseIp("203.0.113.9")).toBe("203.0.113.9");
    expect(parseIp("ip:203.0.113.9")).toBe("203.0.113.9");
    expect(parseIp("IP:203.0.113.9")).toBe("203.0.113.9");
    expect(parseIp("203.0.113.9:30120")).toBe("203.0.113.9");
    expect(parseIp("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(parseIp("[2001:db8::1]")).toBe("2001:db8::1");
    expect(parseIp("fe80::1%eth0")).toBe("fe80::1");
    expect(parseIp("  203.0.113.9 ")).toBe("203.0.113.9");
  });

  it("rejects anything that is not an address", () => {
    for (const value of ["", "ip:", "localhost", "999.1.1.1", "203.0.113", "steam:110000100000000", "1.2.3.4.5"]) {
      expect(parseIp(value)).toBeNull();
    }
  });
});

describe("lookupGeo", () => {
  afterEach(() => setGeoReadersForTests(undefined));

  const readers = (v4: Record<string, unknown>, v6: Record<string, unknown> = {}) => ({
    v4: { get: (ip: string) => v4[ip] ?? null } as never,
    v6: { get: (ip: string) => v6[ip] ?? null } as never,
  });

  it("returns the country and the point from the matching address family", () => {
    setGeoReadersForTests(readers(
      { "203.0.113.9": { country_code: "DE", latitude: 50.1, longitude: 8.6 } },
      { "2001:db8::1": { country_code: "FR", latitude: 48.8, longitude: 2.3 } },
    ));
    expect(lookupGeo("203.0.113.9")).toEqual({ country: "DE", lat: 50.1, lon: 8.6 });
    expect(lookupGeo("2001:db8::1")).toEqual({ country: "FR", lat: 48.8, lon: 2.3 });
  });

  it("keeps the country but drops a point it cannot trust", () => {
    setGeoReadersForTests(readers({
      "203.0.113.1": { country_code: "DE" },
      "203.0.113.2": { country_code: "DE", latitude: 0, longitude: 0 },
      "203.0.113.3": { country_code: "DE", latitude: 91, longitude: 8 },
      "203.0.113.4": { country_code: "DE", latitude: "50", longitude: 8 },
    }));
    for (const ip of ["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"]) {
      expect(lookupGeo(ip)).toEqual({ country: "DE", lat: null, lon: null });
    }
  });

  it("returns null for unknown addresses, bad country codes and a database that did not load", () => {
    setGeoReadersForTests(readers({
      "203.0.113.5": { country_code: "de", latitude: 50, longitude: 8 },
      "203.0.113.6": { country_code: "DEU", latitude: 50, longitude: 8 },
      "203.0.113.7": { latitude: 50, longitude: 8 },
    }));
    for (const ip of ["198.51.100.1", "203.0.113.5", "203.0.113.6", "203.0.113.7", "not-an-ip"]) {
      expect(lookupGeo(ip)).toBeNull();
    }
    setGeoReadersForTests(null);
    expect(lookupGeo("203.0.113.9")).toBeNull();
  });

  it("returns null when the reader throws", () => {
    setGeoReadersForTests({
      v4: { get: () => { throw new Error("corrupt"); } } as never,
      v6: { get: () => null } as never,
    });
    expect(lookupGeo("203.0.113.9")).toBeNull();
  });
});

describe("blurPoint", () => {
  it("is deterministic for the same seed and different for another", () => {
    const first = blurPoint(50.1, 8.6, "lic-1:203.0.113.9");
    expect(blurPoint(50.1, 8.6, "lic-1:203.0.113.9")).toEqual(first);
    expect(blurPoint(50.1, 8.6, "lic-1:203.0.113.10")).not.toEqual(first);
  });

  it("keeps the original point inside the drawn area without putting it at the centre", () => {
    let atCentre = 0;
    for (let index = 0; index < 500; index += 1) {
      const original = { lat: -33.87 + (index % 7), lon: 151.2 + (index % 11) };
      const blurred = blurPoint(original.lat, original.lon, `seed-${index}`);
      const km = distanceKm(original.lat, original.lon, blurred.lat, blurred.lon);
      expect(km).toBeLessThanOrEqual(GLOBE_BLUR_OFFSET_KM + 0.05);
      expect(GLOBE_BLUR_OFFSET_KM).toBeLessThan(GLOBE_BLUR_RADIUS_KM);
      if (km < 0.05) atCentre += 1;
    }
    expect(atCentre).toBeLessThan(10);
  });

  it("stays a valid coordinate next to the poles and across the date line", () => {
    const polar = blurPoint(89.9, 10, "polar");
    expect(Math.abs(polar.lat)).toBeLessThanOrEqual(85);
    for (let index = 0; index < 200; index += 1) {
      const wrapped = blurPoint(10, 179.99, `wrap-${index}`);
      expect(wrapped.lon).toBeGreaterThanOrEqual(-180);
      expect(wrapped.lon).toBeLessThanOrEqual(180);
    }
  });
});

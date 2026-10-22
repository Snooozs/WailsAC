import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

export const GLOBE_STYLE_URL = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
export const EARTH_TILES =
  "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg";

function oklchLinear(L: number, C: number, hueDegrees: number): [number, number, number] {
  const h = (hueDegrees * Math.PI) / 180;
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** An OKLCH colour as the rgba() string MapLibre paints with (the style does not parse oklch()). */
export function oklchToRgba(L: number, C: number, h: number, alpha = 1): string {
  const gamma = (value: number) => Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
  const [r, g, b] = oklchLinear(L, C, h);
  return `rgba(${gamma(r)},${gamma(g)},${gamma(b)},${alpha})`;
}

const css = oklchToRgba;

export type Palette = ReturnType<typeof palette>;

export function palette() {
  return {
    land: css(0.44, 0.065, 125),
    landAlt: css(0.42, 0.07, 130),
    park: css(0.38, 0.08, 142),
    landRes: css(0.52, 0.035, 90),
    landuseOther: css(0.4, 0.06, 140),
    wood: css(0.34, 0.08, 148),
    grass: css(0.46, 0.085, 135),
    scrub: css(0.45, 0.06, 110),
    water: css(0.36, 0.1, 248),
    waterShadow: css(0.32, 0.09, 248),
    waterway: css(0.45, 0.1, 245),
    building: css(0.58, 0.03, 80),
    buildingTop: css(0.64, 0.03, 80),
    casing: css(0.3, 0.04, 120),
    roadLow: css(0.78, 0.015, 90),
    roadMid: css(0.84, 0.02, 90),
    roadMajor: css(0.88, 0.07, 85),
    roadHi: css(0.8, 0.13, 70),
    rail: css(0.6, 0.01, 90),
    borderMinor: css(0.85, 0.02, 90, 0.45),
    countryOutline: css(0.96, 0.01, 90, 0.9),
    label: css(0.96, 0.005, 90),
    labelCity: css(1, 0, 0),
    labelDim: css(0.9, 0.01, 90),
    labelWater: css(0.84, 0.06, 245),
    labelCountry: css(0.97, 0.005, 90),
    halo: css(0.16, 0.03, 250, 0.9),
  };
}

const fadeIn = (max = 1) => ["interpolate", ["linear"], ["zoom"], 6.4, 0, 8.4, max];

type Paint = Record<string, unknown>;

/** Recolours one layer of the CARTO Dark Matter style into the Earth look: green land, blue water. */
export function paintFor(layer: Pick<LayerSpecification, "id" | "type">, C: Palette): Paint {
  const { id, type } = layer;
  if (type === "background") return { "background-color": C.land };
  if (type === "fill") {
    if (id === "water") return { "fill-color": C.water, "fill-opacity": fadeIn() };
    if (id === "water_shadow") return { "fill-color": C.waterShadow, "fill-opacity": fadeIn(0.6) };
    if (id === "building") return { "fill-color": C.building };
    if (id === "building-top") return { "fill-color": C.buildingTop, "fill-outline-color": C.casing };
    if (id.startsWith("park")) return { "fill-color": C.park, "fill-opacity": fadeIn(0.7) };
    if (id === "landuse_residential") return { "fill-color": C.landRes, "fill-opacity": fadeIn(0.8) };
    if (id === "landuse") return { "fill-color": C.landuseOther, "fill-opacity": fadeIn() };
    if (id === "landcover") {
      return {
        "fill-color": [
          "match",
          ["get", "kind"],
          ["wood", "forest"],
          C.wood,
          ["scrub", "heath"],
          C.scrub,
          ["grass", "meadow", "grassland", "park", "garden", "village_green", "recreation_ground", "golf_course", "allotments"],
          C.grass,
          C.landAlt,
        ],
        "fill-opacity": fadeIn(),
      };
    }
    return { "fill-color": C.landAlt, "fill-opacity": fadeIn() };
  }
  if (type === "line") {
    if (id === "boundary_country_outline" || id === "boundary_country_inner") return { "line-color": C.countryOutline };
    if (id.startsWith("boundary")) return { "line-color": C.borderMinor };
    if (id === "waterway") return { "line-color": C.waterway, "line-opacity": fadeIn() };
    if (id.startsWith("rail") || id.endsWith("_rail") || id.endsWith("_rail_dash")) return { "line-color": C.rail };
    if (id.startsWith("aeroway")) return { "line-color": C.roadLow };
    if (id.includes("_case")) return { "line-color": C.casing };
    if (/_mot_|_trunk_/.test(id)) return { "line-color": C.roadHi };
    if (/_pri_/.test(id)) return { "line-color": C.roadMajor };
    if (/_sec_/.test(id)) return { "line-color": C.roadMid };
    return { "line-color": C.roadLow };
  }
  if (type === "symbol") {
    const paint: Paint = { "text-halo-color": C.halo };
    if (id.startsWith("place_city_dot") || id.startsWith("place_capital_dot")) {
      paint["icon-opacity"] = 0;
      paint["text-color"] = C.labelCity;
      return paint;
    }
    if (id.startsWith("place_country")) paint["text-color"] = C.labelCountry;
    else if (id.startsWith("place_city") || id.startsWith("place_town") || id.startsWith("place_state")) paint["text-color"] = C.labelCity;
    else if (id.startsWith("watername") || id === "waterway_label") paint["text-color"] = C.labelWater;
    else if (id.startsWith("roadname") || id === "housenumber" || id.startsWith("poi")) paint["text-color"] = C.labelDim;
    else paint["text-color"] = C.label;
    return paint;
  }
  return {};
}

/** The fetched CARTO style turned into the Earth look: recoloured layers, globe projection and the NASA
 * Blue Marble raster below the street map, which fades out from region zoom on. */
export function earthStyle(base: StyleSpecification): StyleSpecification {
  const colors = palette();
  const style: StyleSpecification = {
    ...base,
    layers: base.layers.map((layer) => ({
      ...layer,
      paint: { ...((layer as { paint?: Paint }).paint ?? {}), ...paintFor(layer, colors) },
    })) as LayerSpecification[],
    sources: {
      ...base.sources,
      earth: {
        type: "raster",
        tileSize: 256,
        maxzoom: 8,
        tiles: [EARTH_TILES],
        attribution: "Imagery © NASA EOSDIS GIBS",
      },
    },
    projection: { type: "globe" },
  };
  style.layers.splice(1, 0, {
    id: "earth",
    type: "raster",
    source: "earth",
    paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 0, 1, 6.4, 1, 8.4, 0], "raster-fade-duration": 150 },
  } as LayerSpecification);
  return style;
}

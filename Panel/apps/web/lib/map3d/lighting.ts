import * as THREE from "three";

export type LightingPreset = "day" | "golden" | "night";

export const LIGHTING_LABEL: Record<LightingPreset, string> = { day: "Day", golden: "Golden hour", night: "Night" };

type Look = {
  azimuth: number; // compass degrees the sun stands at, 0 = north, 90 = east
  elevation: number; // degrees above the horizon
  sun: string;
  ambient: string;
  tint: string;
  exposure: number;
  horizon: string;
  zenith: string;
  fog: string;
  fogDensity: number;
  night: number;
};

const LOOKS: Record<LightingPreset, Look> = {
  day: {
    azimuth: 250,
    elevation: 52,
    sun: "#fff0d6",
    ambient: "#8296b8",
    tint: "#ffffff",
    exposure: 1,
    horizon: "#c3d8ee",
    zenith: "#4a82c4",
    fog: "#bcd3ea",
    fogDensity: 0.000026,
    night: 0,
  },
  golden: {
    azimuth: 288,
    elevation: 13,
    sun: "#ffab62",
    ambient: "#6a5f7a",
    tint: "#ffd6b0",
    exposure: 0.96,
    horizon: "#f5b98c",
    zenith: "#3e4d88",
    fog: "#d9a98c",
    fogDensity: 0.00003,
    night: 0,
  },
  night: {
    azimuth: 110,
    elevation: 34,
    sun: "#6f86c8",
    ambient: "#2a3a66",
    tint: "#8aa6ff",
    exposure: 0.42,
    horizon: "#1b2a4c",
    zenith: "#04070f",
    fog: "#0e1630",
    fogDensity: 0.000034,
    night: 1,
  },
};

/** The values every shader of the map reads. One object, shared by reference, so a change reaches all of them. */
export function createLightingUniforms() {
  return {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color() },
    uAmbient: { value: new THREE.Color() },
    uTint: { value: new THREE.Color() },
    uExposure: { value: 1 },
    uFogColor: { value: new THREE.Color() },
    uFogDensity: { value: 0.00003 },
    uHorizon: { value: new THREE.Color() },
    uZenith: { value: new THREE.Color() },
    uNight: { value: 0 },
    uTime: { value: 0 },
  };
}

export type LightingUniforms = ReturnType<typeof createLightingUniforms>;

export function applyLighting(uniforms: LightingUniforms, preset: LightingPreset): void {
  const look = LOOKS[preset];
  const azimuth = THREE.MathUtils.degToRad(look.azimuth);
  const elevation = THREE.MathUtils.degToRad(look.elevation);
  uniforms.uSunDir.value.set(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), -Math.cos(azimuth) * Math.cos(elevation));
  uniforms.uSunColor.value.set(look.sun);
  uniforms.uAmbient.value.set(look.ambient);
  uniforms.uTint.value.set(look.tint);
  uniforms.uExposure.value = look.exposure;
  uniforms.uFogColor.value.set(look.fog);
  uniforms.uFogDensity.value = look.fogDensity;
  uniforms.uHorizon.value.set(look.horizon);
  uniforms.uZenith.value.set(look.zenith);
  uniforms.uNight.value = look.night;
}

export function lightingBackground(preset: LightingPreset): string {
  return LOOKS[preset].fog;
}

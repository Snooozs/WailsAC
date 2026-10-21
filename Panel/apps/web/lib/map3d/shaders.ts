// GLSL for the 3D map. Written in the classic dialect (varying, texture2D, gl_FragColor): three
// translates it for WebGL 2. Heights come from one world-wide half-float texture in metres, so every
// tile, whatever its level, sees the same terrain and neighbouring levels agree at their borders.

export const TERRAIN_VERTEX = /* glsl */ `
uniform sampler2D uHeights;
uniform vec4 uTile;      // scene x, scene z of the north-west corner, edge length, downward bias in metres
uniform float uWorld;
uniform float uEx;
uniform float uSkirt;
attribute float aSkirt;
varying vec2 vUv;
varying vec3 vWorld;

void main() {
  vUv = uv;
  float sx = uTile.x + position.x * uTile.z;
  float sz = uTile.y + position.z * uTile.z;
  vec2 wuv = (vec2(sx, sz) + 0.5 * uWorld) / uWorld;
  float h = texture2D(uHeights, wuv).r;
  float y = max(h, 0.0) * uEx - uTile.w - aSkirt * uSkirt;
  vWorld = vec3(sx, y, sz);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

export const TERRAIN_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform sampler2D uHeights;
uniform sampler2D uDetail;
uniform float uWorld;
uniform float uEx;
uniform float uCell;
uniform vec2 uTexel;
uniform float uTime;
uniform float uExposure;
uniform float uFogDensity;
uniform float uNight;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uTint;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform float uHasRelief;
varying vec2 vUv;
varying vec3 vWorld;

float H(vec2 wuv) { return max(texture2D(uHeights, wuv).r, 0.0); }

void main() {
  vec2 wuv = (vWorld.xz + 0.5 * uWorld) / uWorld;
  vec3 albedo = texture2D(uMap, vUv).rgb;
  float h = texture2D(uHeights, wuv).r;
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera);
  vec3 view = toCamera / max(dist, 0.001);

  vec3 n = vec3(0.0, 1.0, 0.0);
  if (uHasRelief > 0.5) {
    vec2 dx = vec2(uTexel.x, 0.0);
    vec2 dz = vec2(0.0, uTexel.y);
    float dhdx = (H(wuv + dx) - H(wuv - dx)) * uEx / (2.0 * uCell);
    float dhdz = (H(wuv + dz) - H(wuv - dz)) * uEx / (2.0 * uCell);
    n = normalize(vec3(-dhdx, 1.0, -dhdz));
  }

  float closeFade = 1.0 - smoothstep(120.0, 1400.0, dist);
  if (closeFade > 0.0) {
    vec2 p = vWorld.xz * 0.22;
    vec2 g = texture2D(uDetail, p).rg + texture2D(uDetail, p * 3.7).gb - 1.0;
    n = normalize(n + vec3(g.x, 0.0, g.y) * 0.22 * closeFade);
  }

  float water = 1.0 - smoothstep(-0.15, 0.35, h);
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 lit = uAmbient + uSunColor * ndl;
  vec3 flatLit = uAmbient + uSunColor * max(uSunDir.y, 0.05);
  vec3 col = albedo * mix(vec3(1.0), lit / flatLit, 0.85);

  float micro = texture2D(uDetail, vWorld.xz * 0.37).b - 0.5;
  col *= 1.0 + micro * 0.5 * closeFade * (1.0 - water);

  if (water > 0.001) {
    vec2 p1 = vWorld.xz * 0.045 + vec2(uTime * 0.03, uTime * 0.021);
    vec2 p2 = vWorld.xz * 0.11 - vec2(uTime * 0.04, uTime * 0.033);
    vec2 g = (texture2D(uDetail, p1).rg - 0.5) + (texture2D(uDetail, p2).gb - 0.5);
    vec3 nw = normalize(vec3(g.x * 0.5, 1.0, g.y * 0.5));
    float fresnel = 0.05 + 0.85 * pow(1.0 - max(dot(nw, view), 0.0), 4.0);
    vec3 sky = mix(uFogColor, uZenith, 0.45);
    float spec = pow(max(dot(reflect(-uSunDir, nw), view), 0.0), 240.0);
    vec3 sea = albedo * (0.78 + 0.22 * ndl) + sky * fresnel * 0.5 + uSunColor * spec * 1.4;
    col = mix(col, sea, water);
  }

  col *= uTint * uExposure;
  float fog = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

export const OCEAN_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

export const OCEAN_FRAGMENT = /* glsl */ `
uniform sampler2D uDetail;
uniform float uTime;
uniform float uExposure;
uniform float uFogDensity;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uTint;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform vec3 uDeep;
varying vec3 vWorld;

void main() {
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera);
  vec3 view = toCamera / max(dist, 0.001);
  vec2 p1 = vWorld.xz * 0.045 + vec2(uTime * 0.03, uTime * 0.021);
  vec2 p2 = vWorld.xz * 0.11 - vec2(uTime * 0.04, uTime * 0.033);
  vec2 g = (texture2D(uDetail, p1).rg - 0.5) + (texture2D(uDetail, p2).gb - 0.5);
  float calm = smoothstep(2500.0, 12000.0, dist);
  vec3 nw = normalize(vec3(g.x * 0.5 * (1.0 - calm), 1.0, g.y * 0.5 * (1.0 - calm)));
  float fresnel = 0.05 + 0.85 * pow(1.0 - max(dot(nw, view), 0.0), 4.0);
  vec3 sky = mix(uFogColor, uZenith, 0.45);
  float spec = pow(max(dot(reflect(-uSunDir, nw), view), 0.0), 240.0);
  vec3 col = uDeep * (0.82 + 0.18 * max(dot(nw, uSunDir), 0.0)) + sky * fresnel * 0.5 + uSunColor * spec * 1.4;
  col *= uTint * uExposure;
  float fog = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

export const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 pos = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_Position = pos.xyww;
}
`;

export const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uFogColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uNight;
varying vec3 vDir;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDir);
  float up = max(dir.y, 0.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.5));
  col = mix(col, uFogColor, 1.0 - smoothstep(0.0, 0.07, dir.y));
  float sunAmount = max(dot(dir, uSunDir), 0.0);
  col += uSunColor * (pow(sunAmount, 900.0) * 3.0 + pow(sunAmount, 12.0) * 0.28) * (1.0 - uNight * 0.55);
  float star = step(0.9965, hash(floor(dir * 380.0)));
  col += vec3(star) * uNight * smoothstep(0.05, 0.4, dir.y);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

// Players are drawn as flat dots of a constant size on screen, whatever the zoom, so a lone player
// stays findable from 15 km up and does not swell into a blob close to the ground.
export const DOT_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute vec2 aState;   // x: selected, y: hovered
attribute float aSize;   // pixels
uniform float uScale;
varying vec3 vColor;
varying vec2 vState;

void main() {
  vColor = aColor;
  vState = aState;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale * (1.0 + 0.3 * aState.x + 0.18 * aState.y);
}
`;

export const DOT_FRAGMENT = /* glsl */ `
uniform float uTime;
varying vec3 vColor;
varying vec2 vState;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = length(p);
  if (d > 1.0) discard;
  float core = 1.0 - smoothstep(0.37, 0.41, d);
  float rim = smoothstep(0.37, 0.41, d) * (1.0 - smoothstep(0.49, 0.53, d));
  float glow = (1.0 - smoothstep(0.5, 1.0, d)) * (0.3 + 0.5 * vState.y);
  float pulse = 0.6 + 0.4 * sin(uTime * 4.0);
  float ring = vState.x * smoothstep(0.7, 0.74, d) * (1.0 - smoothstep(0.82, 0.88, d)) * pulse;
  float alpha = clamp(core + rim + ring + glow, 0.0, 1.0);
  vec3 col = (vColor * (core + glow) + vec3(1.0) * rim + vec3(1.0, 0.36, 0.31) * ring) / max(core + rim + ring + glow, 0.001);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`;

export const HALO_VERTEX = /* glsl */ `
attribute float aSize;   // pixels
attribute float aPower;  // 0..1, grows with the number of players
uniform float uScale;
varying float vPower;

void main() {
  vPower = aPower;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale;
}
`;

export const HALO_FRAGMENT = /* glsl */ `
uniform float uTime;
varying float vPower;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = length(p);
  if (d > 1.0) discard;
  float breathe = 1.0 + 0.07 * sin(uTime * 2.2);
  float body = pow(1.0 - d, 1.8) * 0.55 * vPower * breathe;
  float ring = smoothstep(0.8, 0.86, d) * (1.0 - smoothstep(0.9, 0.96, d)) * 0.5 * vPower;
  gl_FragColor = vec4(vec3(1.0, 0.13, 0.12), clamp(body + ring, 0.0, 1.0));
  #include <colorspace_fragment>
}
`;

// The view cone: a fan that leaves the dot in the direction the player faces, like the heading beam in
// Apple Maps. It is a point sprite turned on screen, so it follows the camera when the map rotates or
// tilts: the vertex shader projects the heading direction and hands the resulting screen angle on.
export const CONE_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aDir;     // unit vector in scene space, y = 0
attribute float aSize;   // pixels, twice the length of the fan
attribute float aAlpha;
uniform float uScale;
uniform float uAspect;
varying vec3 vColor;
varying float vAlpha;
varying float vAngle;

void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 from = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 to = projectionMatrix * modelViewMatrix * vec4(position + aDir * 12.0, 1.0);
  vec2 d = to.xy / to.w - from.xy / from.w;
  d.x *= uAspect;
  vAngle = length(d) < 1e-7 ? 1.5708 : atan(d.y, d.x);
  gl_Position = from;
  gl_PointSize = aSize * uScale;
}
`;

export const CONE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vAngle;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  p.y = -p.y;
  float c = cos(vAngle);
  float s = sin(vAngle);
  vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
  float r = length(q);
  if (r > 1.0 || r < 0.01) discard;
  float off = abs(atan(q.y, q.x));
  float spread = 0.62;
  float edge = 1.0 - smoothstep(spread - 0.2, spread, off);
  float fade = 1.0 - smoothstep(0.12, 1.0, r);
  float start = smoothstep(0.0, 0.1, r);
  float alpha = edge * fade * start * 0.95 * vAlpha;
  gl_FragColor = vec4(vColor, alpha);
  #include <colorspace_fragment>
}
`;

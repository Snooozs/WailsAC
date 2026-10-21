import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

import { DEFAULT_GROUP_RADIUS, groupPlayers, type PlayerGroup } from "@/lib/map3d/groups";
import type { HeightField } from "@/lib/map3d/heightfield";
import { CONE_FRAGMENT, CONE_VERTEX, DOT_FRAGMENT, DOT_VERTEX, HALO_FRAGMENT, HALO_VERTEX } from "@/lib/map3d/shaders";
import { gtaToScene, headingDirection } from "@/lib/map3d/world";

export type PlayerStatus = "ON_FOOT" | "IN_VEHICLE" | "SWIMMING" | "DEAD";

export type PlayerView = {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  status: PlayerStatus;
};

/** Status colours of the player list. */
export const STATUS_COLOR: Record<PlayerStatus, string> = {
  ON_FOOT: "#f3f6fb",
  IN_VEHICLE: "#38bdf8",
  SWIMMING: "#2dd4bf",
  DEAD: "#ff3b3b",
};

// A group on the map is red, so a dead player must not be: on the map the dead are grey.
const DOT_COLOR: Record<PlayerStatus, string> = { ...STATUS_COLOR, DEAD: "#9ca3af" };
const GROUP_COLOR = "#ff2d2d";

// The view cone takes its own colour: a white dot would leave a white fan that vanishes on bright ground.
const CONE_COLOR: Record<PlayerStatus, string> = { ON_FOOT: "#4da3ff", IN_VEHICLE: "#38bdf8", SWIMMING: "#2dd4bf", DEAD: "#9ca3af" };
const CONE_LENGTH = 64;
const SELECTED_CONE_LENGTH = 92;
const CONE_VISIBLE_UNTIL = 6500;
const CONE_FADE_RANGE = 3000;

const DOT_SIZE = 30;
const GROUP_DOT_SIZE = 34;
const MIN_HALO_PIXELS = 58;
const MAX_HALO_PIXELS = 280;
const TRAIL_POINTS = 90;
const TRAIL_STEP_METERS = 4;
const LABEL_DISTANCE = 6500;
const GROUP_LABEL_DISTANCE = 900;
const AIRBORNE_SLACK = 90;
const LIFT = 1.2;

type Marker = {
  id: number;
  name: string;
  status: PlayerStatus;
  target: THREE.Vector3;
  shown: THREE.Vector3;
  gtaZ: number;
  heading: number;
  fresh: boolean;
  grouped: boolean;
  label: CSS2DObject;
  labelText: HTMLSpanElement;
  labelDot: HTMLSpanElement;
  trail: THREE.Line;
  trailAttr: THREE.BufferAttribute;
  trailPoints: THREE.Vector3[];
};

type Badge = { object: CSS2DObject; text: HTMLSpanElement };

/** Players as dots, red where several stand together, with a fading trail and a name label. */
export class PlayerLayer {
  readonly group = new THREE.Group();
  private readonly markers = new Map<number, Marker>();
  private readonly time = { value: 0 };
  private readonly scale = { value: 1 };
  private readonly aspect = { value: 1 };
  private readonly dotMaterial: THREE.ShaderMaterial;
  private readonly haloMaterial: THREE.ShaderMaterial;
  private readonly coneMaterial: THREE.ShaderMaterial;
  private readonly dots = new THREE.Points(new THREE.BufferGeometry());
  private readonly halos = new THREE.Points(new THREE.BufferGeometry());
  private readonly cones = new THREE.Points(new THREE.BufferGeometry());
  private readonly badges: Badge[] = [];
  private groups: PlayerGroup[] = [];
  private groupRadius = DEFAULT_GROUP_RADIUS;
  private capacity = 0;
  private haloCapacity = 0;
  private coneCapacity = 0;
  private selected: number | null = null;
  private hovered: number | null = null;
  private labels = true;
  private trails = true;
  private clock = 0;
  private readonly projected = new THREE.Vector3();

  constructor(private readonly maxPointSize = 256) {
    this.dotMaterial = new THREE.ShaderMaterial({
      vertexShader: DOT_VERTEX,
      fragmentShader: DOT_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: { uTime: this.time, uScale: this.scale },
    });
    this.haloMaterial = new THREE.ShaderMaterial({
      vertexShader: HALO_VERTEX,
      fragmentShader: HALO_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: this.time, uScale: this.scale },
    });
    this.coneMaterial = new THREE.ShaderMaterial({
      vertexShader: CONE_VERTEX,
      fragmentShader: CONE_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: { uScale: this.scale, uAspect: this.aspect },
    });
    this.dots.material = this.dotMaterial;
    this.halos.material = this.haloMaterial;
    this.cones.material = this.coneMaterial;
    for (const points of [this.dots, this.halos, this.cones]) {
      points.frustumCulled = false;
      points.geometry.setDrawRange(0, 0);
    }
    this.halos.renderOrder = 900;
    this.cones.renderOrder = 950;
    this.dots.renderOrder = 1000;
    this.group.add(this.halos, this.cones, this.dots);
  }

  get count(): number {
    return this.markers.size;
  }

  position(id: number): THREE.Vector3 | null {
    const marker = this.markers.get(id);
    if (!marker) return null;
    // A marker that has not been through its first update is still at the origin: its target is the truth.
    return marker.fresh ? marker.target : marker.shown;
  }

  setLabels(on: boolean): void {
    this.labels = on;
  }

  setTrails(on: boolean): void {
    this.trails = on;
  }

  setHeadingCones(on: boolean): void {
    this.cones.visible = on;
  }

  setSelected(id: number | null): void {
    this.selected = id;
  }

  setHover(id: number | null): void {
    this.hovered = id;
  }

  /** Metres within which players count as one spot; 0 turns the grouping off. */
  setGroupRadius(meters: number): void {
    this.groupRadius = meters;
    this.regroup();
  }

  /** Forgets the trails: their heights depend on the relief exaggeration. */
  resetTrails(): void {
    for (const marker of this.markers.values()) {
      marker.trailPoints = [];
      marker.trail.geometry.setDrawRange(0, 0);
    }
  }

  /** The player whose dot is closest to a screen position, within `radius` pixels. */
  pick(clientX: number, clientY: number, rect: DOMRect, camera: THREE.Camera, radius = 16): number | null {
    let best: number | null = null;
    let bestDistance = radius;
    for (const marker of this.markers.values()) {
      this.projected.copy(marker.shown).project(camera);
      if (this.projected.z > 1 || this.projected.z < -1) continue;
      const sx = rect.left + (this.projected.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projected.y * 0.5 + 0.5) * rect.height;
      const distance = Math.hypot(sx - clientX, sy - clientY);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = marker.id;
      }
    }
    return best;
  }

  private createMarker(player: PlayerView): Marker {
    const element = document.createElement("div");
    element.className =
      "pointer-events-none flex translate-x-4 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/15 bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-lg backdrop-blur-sm";
    const labelDot = document.createElement("span");
    labelDot.className = "size-1.5 rounded-full";
    const labelText = document.createElement("span");
    element.append(labelDot, labelText);
    const label = new CSS2DObject(element);

    const trailGeometry = new THREE.BufferGeometry();
    const trailAttr = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 4), 4);
    trailGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3), 3));
    trailGeometry.setAttribute("color", trailAttr);
    trailGeometry.setDrawRange(0, 0);
    const trail = new THREE.Line(trailGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    trail.frustumCulled = false;

    this.group.add(label, trail);
    const target = new THREE.Vector3();
    return {
      id: player.id,
      name: player.name,
      status: player.status,
      target,
      shown: target.clone(),
      gtaZ: player.z,
      heading: player.heading,
      fresh: true,
      grouped: false,
      label,
      labelText,
      labelDot,
      trail,
      trailAttr,
      trailPoints: [],
    };
  }

  setPlayers(players: PlayerView[]): void {
    const seen = new Set<number>();
    for (const player of players) {
      if (![player.x, player.y, player.z].every(Number.isFinite)) continue;
      seen.add(player.id);
      let marker = this.markers.get(player.id);
      if (!marker) {
        marker = this.createMarker(player);
        this.markers.set(player.id, marker);
      }
      marker.status = player.status;
      marker.labelDot.style.backgroundColor = DOT_COLOR[player.status];
      const [sx, , sz] = gtaToScene(player.x, player.y);
      marker.target.set(sx, 0, sz);
      marker.gtaZ = player.z;
      marker.heading = Number.isFinite(player.heading) ? player.heading : 0;
      marker.name = player.name;
      marker.labelText.textContent = player.name;
    }
    for (const [id, marker] of this.markers) {
      if (seen.has(id)) continue;
      this.remove(marker);
      this.markers.delete(id);
    }
    this.regroup();
  }

  private regroup(): void {
    this.groups = groupPlayers(
      [...this.markers.values()].map((marker) => ({ id: marker.id, x: marker.target.x, z: marker.target.z })),
      this.groupRadius
    );
    for (const marker of this.markers.values()) marker.grouped = false;
    for (const group of this.groups) {
      for (const id of group.ids) {
        const marker = this.markers.get(id);
        if (marker) marker.grouped = true;
      }
    }
  }

  private remove(marker: Marker): void {
    this.group.remove(marker.label, marker.trail);
    marker.label.element.remove();
    marker.trail.geometry.dispose();
    (marker.trail.material as THREE.Material).dispose();
  }

  private ensureDotCapacity(count: number): void {
    if (count <= this.capacity) return;
    this.capacity = Math.max(64, count * 2);
    const geometry = this.dots.geometry;
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array(this.capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aState", new THREE.BufferAttribute(new Float32Array(this.capacity * 2), 2).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(this.capacity), 1).setUsage(THREE.DynamicDrawUsage));
  }

  private ensureConeCapacity(count: number): void {
    if (count <= this.coneCapacity) return;
    this.coneCapacity = Math.max(64, count * 2);
    const geometry = this.cones.geometry;
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.coneCapacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array(this.coneCapacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aDir", new THREE.BufferAttribute(new Float32Array(this.coneCapacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(this.coneCapacity), 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aAlpha", new THREE.BufferAttribute(new Float32Array(this.coneCapacity), 1).setUsage(THREE.DynamicDrawUsage));
  }

  private ensureHaloCapacity(count: number): void {
    if (count <= this.haloCapacity) return;
    this.haloCapacity = Math.max(32, count * 2);
    const geometry = this.halos.geometry;
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(this.haloCapacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(this.haloCapacity), 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute("aPower", new THREE.BufferAttribute(new Float32Array(this.haloCapacity), 1).setUsage(THREE.DynamicDrawUsage));
  }

  private badge(index: number): Badge {
    let badge = this.badges[index];
    if (!badge) {
      const element = document.createElement("div");
      element.className = "pointer-events-none -translate-y-4 translate-x-3";
      const text = document.createElement("span");
      text.className = "flex min-w-5 items-center justify-center rounded-full bg-[#ff2d2d] px-1.5 text-[10px] font-bold leading-5 text-white shadow-lg ring-2 ring-black/40";
      element.append(text);
      const object = new CSS2DObject(element);
      this.group.add(object);
      badge = { object, text };
      this.badges[index] = badge;
    }
    return badge;
  }

  update(dt: number, camera: THREE.PerspectiveCamera, field: HeightField, exaggeration: number, viewportHeight: number, pixelRatio: number): void {
    this.clock += dt;
    this.time.value = this.clock;
    this.scale.value = pixelRatio;
    this.aspect.value = camera.aspect;
    const glide = 1 - Math.exp(-dt * 4.5);
    const metersPerPixelPerUnit = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, viewportHeight);
    const maxHalo = Math.min(MAX_HALO_PIXELS, this.maxPointSize / Math.max(1, pixelRatio));

    this.ensureDotCapacity(this.markers.size);
    this.ensureConeCapacity(this.markers.size);
    const coneGeometry = this.cones.geometry;
    const conePositions = coneGeometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    const coneColors = coneGeometry.getAttribute("aColor") as THREE.BufferAttribute | undefined;
    const coneDirections = coneGeometry.getAttribute("aDir") as THREE.BufferAttribute | undefined;
    const coneSizes = coneGeometry.getAttribute("aSize") as THREE.BufferAttribute | undefined;
    const coneAlphas = coneGeometry.getAttribute("aAlpha") as THREE.BufferAttribute | undefined;
    const maxCone = this.maxPointSize / Math.max(1, pixelRatio) / 2;
    const dotGeometry = this.dots.geometry;
    const positions = dotGeometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    const colors = dotGeometry.getAttribute("aColor") as THREE.BufferAttribute | undefined;
    const states = dotGeometry.getAttribute("aState") as THREE.BufferAttribute | undefined;
    const sizes = dotGeometry.getAttribute("aSize") as THREE.BufferAttribute | undefined;

    const groupColor = new THREE.Color(GROUP_COLOR);
    const color = new THREE.Color();
    let index = 0;
    let coneIndex = 0;
    for (const marker of this.markers.values()) {
      const surface = field.surface(marker.target.x, marker.target.z, exaggeration);
      const airborne = Math.max(0, marker.gtaZ - field.at(marker.target.x, marker.target.z) - AIRBORNE_SLACK);
      marker.target.y = surface + LIFT + airborne;
      if (marker.fresh) {
        marker.shown.copy(marker.target);
        marker.fresh = false;
      } else {
        marker.shown.lerp(marker.target, glide);
      }
      marker.shown.y = Math.max(marker.shown.y, field.surface(marker.shown.x, marker.shown.z, exaggeration) + LIFT);

      const selected = marker.id === this.selected;
      const hovered = marker.id === this.hovered;
      if (positions && colors && states && sizes) {
        positions.setXYZ(index, marker.shown.x, marker.shown.y, marker.shown.z);
        if (marker.grouped) color.copy(groupColor);
        else color.set(DOT_COLOR[marker.status]);
        colors.setXYZ(index, color.r, color.g, color.b);
        states.setXY(index, selected ? 1 : 0, hovered ? 1 : 0);
        sizes.setX(index, marker.grouped ? GROUP_DOT_SIZE : DOT_SIZE);
      }

      const distance = camera.position.distanceTo(marker.shown);
      const coneAlpha = selected ? 1 : THREE.MathUtils.clamp((CONE_VISIBLE_UNTIL - distance) / CONE_FADE_RANGE, 0, 1);
      if (marker.status !== "DEAD" && coneAlpha > 0.01 && conePositions && coneColors && coneDirections && coneSizes && coneAlphas) {
        const [dx, dz] = headingDirection(marker.heading);
        conePositions.setXYZ(coneIndex, marker.shown.x, marker.shown.y, marker.shown.z);
        color.set(marker.grouped ? GROUP_COLOR : CONE_COLOR[marker.status]);
        coneColors.setXYZ(coneIndex, color.r, color.g, color.b);
        coneDirections.setXYZ(coneIndex, dx, 0, dz);
        coneSizes.setX(coneIndex, Math.min(maxCone, selected ? SELECTED_CONE_LENGTH : CONE_LENGTH) * 2);
        coneAlphas.setX(coneIndex, selected ? 1 : coneAlpha * 0.85);
        coneIndex++;
      }
      const crowded = marker.grouped && distance > GROUP_LABEL_DISTANCE;
      const showLabel = selected || hovered || (this.labels && distance < LABEL_DISTANCE && !crowded);
      marker.label.position.copy(marker.shown);
      marker.label.visible = showLabel;
      marker.label.element.style.opacity = selected || hovered ? "1" : String(THREE.MathUtils.clamp(1.6 - distance / 4200, 0.45, 1));
      this.updateTrail(marker);
      index++;
    }
    dotGeometry.setDrawRange(0, index);
    for (const attribute of [positions, colors, states, sizes]) if (attribute) attribute.needsUpdate = true;
    coneGeometry.setDrawRange(0, coneIndex);
    for (const attribute of [conePositions, coneColors, coneDirections, coneSizes, coneAlphas]) if (attribute) attribute.needsUpdate = true;

    this.updateGroups(camera, metersPerPixelPerUnit, maxHalo);
  }

  private updateGroups(camera: THREE.PerspectiveCamera, metersPerPixelPerUnit: number, maxHalo: number): void {
    this.ensureHaloCapacity(this.groups.length);
    const geometry = this.halos.geometry;
    const positions = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    const sizes = geometry.getAttribute("aSize") as THREE.BufferAttribute | undefined;
    const powers = geometry.getAttribute("aPower") as THREE.BufferAttribute | undefined;

    let used = 0;
    for (const group of this.groups) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      let live = 0;
      for (const id of group.ids) {
        const marker = this.markers.get(id);
        if (!marker) continue;
        cx += marker.shown.x;
        cy += marker.shown.y;
        cz += marker.shown.z;
        live++;
      }
      if (live < 2) continue;
      cx /= live;
      cy /= live;
      cz /= live;
      const distance = Math.hypot(camera.position.x - cx, camera.position.y - cy, camera.position.z - cz);
      const metersPerPixel = distance * metersPerPixelPerUnit;
      const spread = (group.extent * 2.6) / Math.max(metersPerPixel, 1e-6);
      const size = THREE.MathUtils.clamp(spread + MIN_HALO_PIXELS + live * 4, MIN_HALO_PIXELS, maxHalo);
      if (positions && sizes && powers) {
        positions.setXYZ(used, cx, cy, cz);
        sizes.setX(used, size);
        powers.setX(used, THREE.MathUtils.clamp(0.55 + live * 0.15, 0.6, 1));
      }
      const badge = this.badge(used);
      badge.object.position.set(cx, cy, cz);
      badge.object.visible = true;
      badge.text.textContent = String(live);
      used++;
    }
    for (let i = used; i < this.badges.length; i++) this.badges[i].object.visible = false;
    geometry.setDrawRange(0, used);
    for (const attribute of [positions, sizes, powers]) if (attribute) attribute.needsUpdate = true;
  }

  private updateTrail(marker: Marker): void {
    marker.trail.visible = this.trails && marker.trailPoints.length > 1;
    const last = marker.trailPoints[marker.trailPoints.length - 1];
    if (!last || last.distanceTo(marker.target) > TRAIL_STEP_METERS) {
      marker.trailPoints.push(new THREE.Vector3(marker.target.x, marker.target.y + 0.6, marker.target.z));
      if (marker.trailPoints.length > TRAIL_POINTS) marker.trailPoints.shift();
      const positions = marker.trail.geometry.getAttribute("position") as THREE.BufferAttribute;
      const color = new THREE.Color(marker.grouped ? GROUP_COLOR : DOT_COLOR[marker.status]);
      const count = marker.trailPoints.length;
      marker.trailPoints.forEach((point, pointIndex) => {
        positions.setXYZ(pointIndex, point.x, point.y, point.z);
        marker.trailAttr.setXYZW(pointIndex, color.r, color.g, color.b, (pointIndex / Math.max(1, count - 1)) * 0.7);
      });
      positions.needsUpdate = true;
      marker.trailAttr.needsUpdate = true;
      marker.trail.geometry.setDrawRange(0, count);
    }
  }

  dispose(): void {
    for (const marker of this.markers.values()) this.remove(marker);
    this.markers.clear();
    for (const badge of this.badges) {
      this.group.remove(badge.object);
      badge.object.element.remove();
    }
    this.badges.length = 0;
    this.dots.geometry.dispose();
    this.halos.geometry.dispose();
    this.cones.geometry.dispose();
    this.dotMaterial.dispose();
    this.haloMaterial.dispose();
    this.coneMaterial.dispose();
  }
}

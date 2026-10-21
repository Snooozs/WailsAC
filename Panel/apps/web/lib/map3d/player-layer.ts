import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

import type { HeightField } from "@/lib/map3d/heightfield";
import { gtaToScene } from "@/lib/map3d/world";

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

export const STATUS_COLOR: Record<PlayerStatus, string> = {
  ON_FOOT: "#f3f6fb",
  IN_VEHICLE: "#38bdf8",
  SWIMMING: "#2dd4bf",
  DEAD: "#ff3b3b",
};

const BRAND = "#ff5b4f";
const TRAIL_POINTS = 90;
const TRAIL_STEP_METERS = 4;
const BEAM_HEIGHT = 9;
const LABEL_DISTANCE = 6500;
const AIRBORNE_SLACK = 90;

type Marker = {
  id: number;
  root: THREE.Group;
  head: THREE.Mesh;
  hit: THREE.Mesh;
  glow: THREE.Sprite;
  beam: THREE.Mesh;
  ring: THREE.Mesh;
  arrow: THREE.Mesh;
  halo: THREE.Mesh;
  label: CSS2DObject;
  labelText: HTMLSpanElement;
  labelDot: HTMLSpanElement;
  trail: THREE.Line;
  trailAttr: THREE.BufferAttribute;
  trailPoints: THREE.Vector3[];
  status: PlayerStatus;
  target: THREE.Vector3;
  shown: THREE.Vector3;
  gtaZ: number;
  heading: number;
  fresh: boolean;
};

function glowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,255,255,0.95)");
    gradient.addColorStop(0.25, "rgba(255,255,255,0.45)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Players as glowing pins that glide between server updates, with a fading trail and a name label. */
export class PlayerLayer {
  readonly group = new THREE.Group();
  private readonly markers = new Map<number, Marker>();
  private readonly beamGeometry = new THREE.CylinderGeometry(0.28, 0.28, 1, 8, 1, true).translate(0, 0.5, 0);
  private readonly headGeometry = new THREE.SphereGeometry(1, 20, 14);
  private readonly hitGeometry = new THREE.SphereGeometry(2.4, 8, 6);
  private readonly ringGeometry = new THREE.RingGeometry(1.7, 2.1, 48).rotateX(-Math.PI / 2);
  private readonly haloGeometry = new THREE.RingGeometry(3.4, 3.8, 64).rotateX(-Math.PI / 2);
  private readonly arrowGeometry = new THREE.ConeGeometry(0.7, 1.9, 10).rotateX(Math.PI / 2).translate(0, 0, 2.9);
  private readonly glow = glowTexture();
  private readonly materials = new Map<PlayerStatus, { head: THREE.MeshBasicMaterial; beam: THREE.MeshBasicMaterial; ring: THREE.MeshBasicMaterial; glow: THREE.SpriteMaterial }>();
  private readonly hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
  private readonly haloMaterial = new THREE.MeshBasicMaterial({ color: BRAND, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
  private selected: number | null = null;
  private labels = true;
  private trails = true;
  private time = 0;

  constructor() {
    for (const status of Object.keys(STATUS_COLOR) as PlayerStatus[]) {
      const color = new THREE.Color(STATUS_COLOR[status]);
      this.materials.set(status, {
        head: new THREE.MeshBasicMaterial({ color }),
        beam: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        ring: new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }),
        glow: new THREE.SpriteMaterial({ map: this.glow, color, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }),
      });
    }
  }

  get count(): number {
    return this.markers.size;
  }

  pickables(): THREE.Object3D[] {
    return [...this.markers.values()].map((marker) => marker.hit);
  }

  idOf(object: THREE.Object3D): number | null {
    for (const marker of this.markers.values()) if (marker.hit === object) return marker.id;
    return null;
  }

  position(id: number): THREE.Vector3 | null {
    return this.markers.get(id)?.shown ?? null;
  }

  setLabels(on: boolean): void {
    this.labels = on;
  }

  setTrails(on: boolean): void {
    this.trails = on;
  }

  /** Forgets the trails: their heights depend on the relief exaggeration. */
  resetTrails(): void {
    for (const marker of this.markers.values()) {
      marker.trailPoints = [];
      marker.trail.geometry.setDrawRange(0, 0);
    }
  }

  setSelected(id: number | null): void {
    this.selected = id;
  }

  private createMarker(player: PlayerView): Marker {
    const materials = this.materials.get(player.status)!;
    const root = new THREE.Group();
    const beam = new THREE.Mesh(this.beamGeometry, materials.beam);
    beam.scale.y = BEAM_HEIGHT;
    const head = new THREE.Mesh(this.headGeometry, materials.head);
    head.position.y = BEAM_HEIGHT;
    const hit = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
    hit.position.y = BEAM_HEIGHT;
    const glow = new THREE.Sprite(materials.glow);
    glow.position.y = BEAM_HEIGHT;
    glow.scale.setScalar(7);
    const ring = new THREE.Mesh(this.ringGeometry, materials.ring);
    ring.position.y = 0.15;
    const arrow = new THREE.Mesh(this.arrowGeometry, materials.head);
    arrow.position.y = 0.2;
    const halo = new THREE.Mesh(this.haloGeometry, this.haloMaterial);
    halo.position.y = 0.1;
    halo.visible = false;
    root.add(beam, head, hit, glow, ring, arrow, halo);

    const element = document.createElement("div");
    element.className =
      "pointer-events-none flex -translate-y-3 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/15 bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-lg backdrop-blur-sm";
    const labelDot = document.createElement("span");
    labelDot.className = "size-1.5 rounded-full";
    const labelText = document.createElement("span");
    element.append(labelDot, labelText);
    const label = new CSS2DObject(element);
    label.position.y = BEAM_HEIGHT + 2.6;
    root.add(label);

    const trailGeometry = new THREE.BufferGeometry();
    const trailAttr = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 4), 4);
    trailGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 3), 3));
    trailGeometry.setAttribute("color", trailAttr);
    trailGeometry.setDrawRange(0, 0);
    const trail = new THREE.Line(trailGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    trail.frustumCulled = false;

    this.group.add(root, trail);
    const target = new THREE.Vector3();
    return {
      id: player.id,
      root,
      head,
      hit,
      glow,
      beam,
      ring,
      arrow,
      halo,
      label,
      labelText,
      labelDot,
      trail,
      trailAttr,
      trailPoints: [],
      status: player.status,
      target,
      shown: target.clone(),
      gtaZ: player.z,
      heading: player.heading,
      fresh: true,
    };
  }

  private restyle(marker: Marker, status: PlayerStatus): void {
    const materials = this.materials.get(status)!;
    marker.beam.material = materials.beam;
    marker.head.material = materials.head;
    marker.arrow.material = materials.head;
    marker.ring.material = materials.ring;
    marker.glow.material = materials.glow;
    marker.labelDot.style.backgroundColor = STATUS_COLOR[status];
    marker.status = status;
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
        this.restyle(marker, player.status);
      } else if (marker.status !== player.status) {
        this.restyle(marker, player.status);
      }
      const [sx, , sz] = gtaToScene(player.x, player.y);
      marker.target.set(sx, 0, sz);
      marker.gtaZ = player.z;
      marker.heading = player.heading;
      marker.labelText.textContent = player.name;
    }
    for (const [id, marker] of this.markers) {
      if (seen.has(id)) continue;
      this.remove(marker);
      this.markers.delete(id);
    }
  }

  private remove(marker: Marker): void {
    this.group.remove(marker.root, marker.trail);
    marker.root.remove(marker.label);
    marker.label.element.remove();
    marker.trail.geometry.dispose();
    (marker.trail.material as THREE.Material).dispose();
  }

  update(dt: number, camera: THREE.Camera, field: HeightField, exaggeration: number): void {
    this.time += dt;
    const glide = 1 - Math.exp(-dt * 4.5);
    for (const marker of this.markers.values()) {
      const surface = field.surface(marker.target.x, marker.target.z, exaggeration);
      const airborne = Math.max(0, marker.gtaZ - field.at(marker.target.x, marker.target.z) - AIRBORNE_SLACK);
      const targetY = surface + 1.2 + airborne;
      marker.target.y = targetY;
      if (marker.fresh) {
        marker.shown.copy(marker.target);
        marker.fresh = false;
      } else {
        marker.shown.lerp(marker.target, glide);
      }
      const ground = field.surface(marker.shown.x, marker.shown.z, exaggeration);
      marker.shown.y = Math.max(marker.shown.y, ground + 1.2);
      marker.root.position.copy(marker.shown);

      const distance = camera.position.distanceTo(marker.shown);
      const selected = marker.id === this.selected;
      const scale = THREE.MathUtils.clamp(distance * 0.0045, 1.3, 90) * (selected ? 1.35 : 1);
      marker.root.scale.setScalar(scale);
      marker.root.rotation.y = 0;
      const heading = THREE.MathUtils.degToRad(marker.heading);
      marker.arrow.rotation.y = Math.PI + heading;
      marker.halo.visible = selected;
      if (selected) marker.halo.scale.setScalar(1 + 0.12 * Math.sin(this.time * 4));
      marker.label.visible = (this.labels && distance < LABEL_DISTANCE) || selected;
      marker.label.element.style.opacity = selected ? "1" : String(THREE.MathUtils.clamp(1.6 - distance / 4200, 0.45, 1));
      this.updateTrail(marker);
    }
  }

  private updateTrail(marker: Marker): void {
    marker.trail.visible = this.trails && marker.trailPoints.length > 1;
    const last = marker.trailPoints[marker.trailPoints.length - 1];
    if (!last || last.distanceTo(marker.target) > TRAIL_STEP_METERS) {
      marker.trailPoints.push(new THREE.Vector3(marker.target.x, marker.target.y + 0.6, marker.target.z));
      if (marker.trailPoints.length > TRAIL_POINTS) marker.trailPoints.shift();
      const positions = marker.trail.geometry.getAttribute("position") as THREE.BufferAttribute;
      const color = new THREE.Color(STATUS_COLOR[marker.status]);
      const count = marker.trailPoints.length;
      marker.trailPoints.forEach((point, index) => {
        positions.setXYZ(index, point.x, point.y, point.z);
        marker.trailAttr.setXYZW(index, color.r, color.g, color.b, (index / Math.max(1, count - 1)) * 0.7);
      });
      positions.needsUpdate = true;
      marker.trailAttr.needsUpdate = true;
      marker.trail.geometry.setDrawRange(0, count);
    }
  }

  dispose(): void {
    for (const marker of this.markers.values()) this.remove(marker);
    this.markers.clear();
    for (const geometry of [this.beamGeometry, this.headGeometry, this.hitGeometry, this.ringGeometry, this.haloGeometry, this.arrowGeometry]) geometry.dispose();
    for (const set of this.materials.values()) {
      set.head.dispose();
      set.beam.dispose();
      set.ring.dispose();
      set.glow.dispose();
    }
    this.hitMaterial.dispose();
    this.haloMaterial.dispose();
    this.glow.dispose();
  }
}

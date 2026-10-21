import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";

import { HeightField, type HeightSource } from "@/lib/map3d/heightfield";
import { applyLighting, createLightingUniforms, lightingBackground, type LightingPreset } from "@/lib/map3d/lighting";
import { PlayerLayer, type PlayerView } from "@/lib/map3d/player-layer";
import { SKY_FRAGMENT, SKY_VERTEX } from "@/lib/map3d/shaders";
import { TerrainLayer, createDetailTexture, createHeightTexture } from "@/lib/map3d/terrain-layer";
import { WORLD_SIZE, gtaToScene, sceneToGta, type MapStyle } from "@/lib/map3d/world";

export type { PlayerView } from "@/lib/map3d/player-layer";

export type EngineStatus = {
  phase: "loading" | "ready" | "error";
  message?: string;
  tilesLoaded: number;
  tilesPending: number;
  relief: HeightSource;
};

export type CameraInfo = { azimuth: number; pitch: number; distance: number };
export type CursorInfo = { x: number; y: number; altitude: number } | null;

export type EngineEvents = {
  onStatus?: (status: EngineStatus) => void;
  onCamera?: (info: CameraInfo) => void;
  onCursor?: (cursor: CursorInfo) => void;
  onSelect?: (id: number | null) => void;
  onHover?: (id: number | null) => void;
};

const MIN_DISTANCE = 22;
const MAX_DISTANCE = 26_000;
const MAX_POLAR = THREE.MathUtils.degToRad(86);
const DEFAULT_PITCH = 52;
const DEFAULT_DISTANCE = 15_500;
const ISLAND_CENTER = new THREE.Vector3(-120, 0, 380);

type Tween = {
  elapsed: number;
  duration: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  from: { distance: number; azimuth: number; polar: number };
  to: { distance: number; azimuth: number; polar: number };
};

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function shortestAngle(from: number, to: number): number {
  const delta = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  return from + (delta < -Math.PI ? delta + Math.PI * 2 : delta);
}

export class Map3DEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 1, 90_000);
  private readonly controls: OrbitControls;
  private readonly lighting = createLightingUniforms();
  private readonly players: PlayerLayer;
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;
  private readonly sky: THREE.Mesh;
  private terrain: TerrainLayer | null = null;
  private field: HeightField = HeightField.flat();
  private heightTexture: THREE.Texture | null = null;
  private detailTexture: THREE.Texture | null = null;

  private exaggeration = 1.4;
  private tween: Tween | null = null;
  private followId: number | null = null;
  private lastFollow: THREE.Vector3 | null = null;
  private raf = 0;
  private last = 0;
  private emitted = 0;
  private cursorAt = 0;
  private pointerDown: { x: number; y: number; at: number } | null = null;
  private hoveredId: number | null = null;
  private disposed = false;
  private ready = false;
  private width = 1;
  private height = 1;
  private nearApplied = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly events: EngineEvents = {}
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const gl = this.renderer.getContext();
    const pointRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | number[] | null;
    this.players = new PlayerLayer(pointRange ? Number(pointRange[1]) : 64);
    this.renderer.domElement.className = "absolute inset-0 z-0 size-full outline-none";
    this.renderer.domElement.tabIndex = 0;
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = "pointer-events-none absolute inset-0 isolate z-0 overflow-hidden";
    container.appendChild(this.labelRenderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.screenSpacePanning = false;
    this.controls.zoomToCursor = true;
    this.controls.minDistance = MIN_DISTANCE;
    this.controls.maxDistance = MAX_DISTANCE;
    this.controls.maxPolarAngle = MAX_POLAR;
    this.controls.zoomSpeed = 1.15;
    this.controls.rotateSpeed = 0.7;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.controls.panSpeed = 1.1;
    this.controls.addEventListener("start", () => {
      this.tween = null;
    });

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(1000, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uHorizon: this.lighting.uHorizon,
          uZenith: this.lighting.uZenith,
          uFogColor: this.lighting.uFogColor,
          uSunDir: this.lighting.uSunDir,
          uSunColor: this.lighting.uSunColor,
          uNight: this.lighting.uNight,
        },
      })
    );
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1000;
    this.scene.add(this.sky, this.players.group);

    this.setLighting("day");
    this.frameDefault(false);

    const canvas = this.renderer.domElement;
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  async init(): Promise<void> {
    this.emit("loading");
    this.field = await HeightField.load();
    if (this.disposed) return;
    this.heightTexture = createHeightTexture(this.field);
    this.detailTexture = createDetailTexture();
    this.terrain = new TerrainLayer(this.field, this.heightTexture, this.detailTexture, this.lighting, this.renderer.capabilities.getMaxAnisotropy());
    this.terrain.setExaggeration(this.exaggeration);
    this.scene.add(this.terrain.group);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  get relief(): HeightSource {
    return this.field.source;
  }

  private emit(phase: EngineStatus["phase"], message?: string, stats?: { loaded: number; pending: number }): void {
    this.events.onStatus?.({
      phase,
      message,
      tilesLoaded: stats?.loaded ?? 0,
      tilesPending: stats?.pending ?? 0,
      relief: this.field.source,
    });
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
    this.labelRenderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  // ---- camera ------------------------------------------------------------------------------------

  private spherical(): { distance: number; azimuth: number; polar: number } {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    return { distance: spherical.radius, azimuth: spherical.theta, polar: spherical.phi };
  }

  private place(target: THREE.Vector3, view: { distance: number; azimuth: number; polar: number }): void {
    const offset = new THREE.Vector3().setFromSpherical(new THREE.Spherical(view.distance, view.polar, view.azimuth));
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(offset);
  }

  private frameDefault(animate: boolean): void {
    this.flyTo(ISLAND_CENTER.clone(), { distance: DEFAULT_DISTANCE, pitch: DEFAULT_PITCH, azimuth: 0 }, animate);
  }

  resetView(): void {
    this.followId = null;
    this.frameDefault(true);
  }

  flyTo(target: THREE.Vector3, view: { distance?: number; pitch?: number; azimuth?: number } = {}, animate = true): void {
    const current = this.spherical();
    const polar = view.pitch === undefined ? current.polar : THREE.MathUtils.degToRad(90 - view.pitch);
    const next = {
      distance: THREE.MathUtils.clamp(view.distance ?? current.distance, MIN_DISTANCE, MAX_DISTANCE),
      azimuth: view.azimuth === undefined ? current.azimuth : shortestAngle(current.azimuth, THREE.MathUtils.degToRad(view.azimuth)),
      polar: THREE.MathUtils.clamp(polar, 0.02, MAX_POLAR),
    };
    const ground = this.field.surface(target.x, target.z, this.exaggeration);
    const to = new THREE.Vector3(target.x, ground, target.z);
    if (!animate) {
      this.place(to, next);
      this.tween = null;
      return;
    }
    const travel = this.controls.target.distanceTo(to);
    const duration = THREE.MathUtils.clamp(0.7 + Math.log10(1 + travel / 120) * 0.55, 0.7, 2.2);
    this.tween = {
      elapsed: 0,
      duration,
      fromTarget: this.controls.target.clone(),
      toTarget: to,
      from: current,
      to: next,
    };
  }

  flyToGta(x: number, y: number, view: { distance?: number; pitch?: number; azimuth?: number } = {}, animate = true): void {
    const [sx, , sz] = gtaToScene(x, y);
    this.flyTo(new THREE.Vector3(sx, 0, sz), view, animate);
  }

  flyToPlayer(id: number): void {
    const position = this.players.position(id);
    if (!position) return;
    const current = this.spherical();
    this.flyTo(position.clone(), { distance: Math.min(current.distance, 650), pitch: Math.max(35, 90 - THREE.MathUtils.radToDeg(current.polar)) });
  }

  zoomBy(factor: number): void {
    const current = this.spherical();
    this.flyTo(this.controls.target.clone(), { distance: current.distance * factor });
  }

  tiltTo(pitch: number): void {
    this.flyTo(this.controls.target.clone(), { pitch });
  }

  resetNorth(): void {
    this.flyTo(this.controls.target.clone(), { azimuth: 0 });
  }

  follow(id: number | null): void {
    this.followId = id;
    this.lastFollow = null;
    if (id !== null) this.flyToPlayer(id);
  }

  // ---- scene options -----------------------------------------------------------------------------

  setPlayers(players: PlayerView[]): void {
    this.players.setPlayers(players);
  }

  setSelected(id: number | null): void {
    this.players.setSelected(id);
  }

  setStyle(style: MapStyle): void {
    this.terrain?.setStyle(style);
  }

  setLighting(preset: LightingPreset): void {
    applyLighting(this.lighting, preset);
    this.renderer.setClearColor(new THREE.Color(lightingBackground(preset)));
  }

  setExaggeration(value: number): void {
    this.exaggeration = value;
    this.terrain?.setExaggeration(value);
    this.players.resetTrails();
  }

  setGroupRadius(meters: number): void {
    this.players.setGroupRadius(meters);
  }

  setLabels(on: boolean): void {
    this.players.setLabels(on);
  }

  setTrails(on: boolean): void {
    this.players.setTrails(on);
  }

  setHeadingCones(on: boolean): void {
    this.players.setHeadingCones(on);
  }

  // ---- picking -----------------------------------------------------------------------------------

  private ndc(event: PointerEvent | MouseEvent): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  }

  private pickGround(ndc: THREE.Vector2): THREE.Vector3 | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    const { origin, direction } = this.raycaster.ray;
    const top = this.field.maxMeters * this.exaggeration + 10;
    let previous = 0;
    let t = 0;
    for (let i = 0; i < 1600 && t < 160_000; i++) {
      const y = origin.y + direction.y * t;
      if (y > top && direction.y >= 0) return null;
      const x = origin.x + direction.x * t;
      const z = origin.z + direction.z * t;
      if (y <= this.field.surface(x, z, this.exaggeration)) {
        let low = previous;
        let high = t;
        for (let k = 0; k < 12; k++) {
          const mid = (low + high) / 2;
          const my = origin.y + direction.y * mid;
          if (my <= this.field.surface(origin.x + direction.x * mid, origin.z + direction.z * mid, this.exaggeration)) high = mid;
          else low = mid;
        }
        const hit = origin.clone().addScaledVector(direction, high);
        hit.y = this.field.surface(hit.x, hit.z, this.exaggeration);
        return hit;
      }
      previous = t;
      t += THREE.MathUtils.clamp(t * 0.004 + 3, 3, 400);
    }
    return null;
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.pointerDown = { x: event.clientX, y: event.clientY, at: performance.now() };
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || event.button !== 0) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5 || performance.now() - down.at > 450) return;
    const id = this.players.pick(event.clientX, event.clientY, this.renderer.domElement.getBoundingClientRect(), this.camera);
    this.events.onSelect?.(id);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    const now = performance.now();
    if (now - this.cursorAt < 45 || event.buttons !== 0) return;
    this.cursorAt = now;
    const hovered = this.players.pick(event.clientX, event.clientY, this.renderer.domElement.getBoundingClientRect(), this.camera);
    if (hovered !== this.hoveredId) {
      this.hoveredId = hovered;
      this.players.setHover(hovered);
      this.renderer.domElement.style.cursor = hovered === null ? "" : "pointer";
      this.events.onHover?.(hovered);
    }
    const point = this.pickGround(this.ndc(event));
    if (!point) {
      this.events.onCursor?.(null);
      return;
    }
    const world = sceneToGta(point.x, point.z);
    this.events.onCursor?.({ x: world.x, y: world.y, altitude: Math.max(0, this.field.at(point.x, point.z)) });
  };

  private readonly onPointerLeave = () => {
    this.events.onCursor?.(null);
    if (this.hoveredId !== null) {
      this.hoveredId = null;
      this.players.setHover(null);
      this.renderer.domElement.style.cursor = "";
      this.events.onHover?.(null);
    }
  };

  private readonly onDoubleClick = (event: MouseEvent) => {
    const point = this.pickGround(this.ndc(event));
    if (!point) return;
    const current = this.spherical();
    this.followId = null;
    this.flyTo(point, { distance: Math.max(MIN_DISTANCE * 4, current.distance * 0.4) });
  };

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    cancelAnimationFrame(this.raf);
    this.emit("error", "The graphics context was lost. Reload the page to continue.");
  };

  // ---- loop --------------------------------------------------------------------------------------

  private readonly frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const elapsed = (now - this.last) / 1000;
    const dt = Math.min(0.1, elapsed);
    this.last = now;
    this.lighting.uTime.value += dt;

    if (this.tween) {
      const tween = this.tween;
      tween.elapsed += Math.min(0.4, elapsed);
      const t = ease(Math.min(1, tween.elapsed / tween.duration));
      const target = tween.fromTarget.clone().lerp(tween.toTarget, t);
      this.place(target, {
        distance: Math.exp(THREE.MathUtils.lerp(Math.log(tween.from.distance), Math.log(tween.to.distance), t)),
        azimuth: THREE.MathUtils.lerp(tween.from.azimuth, tween.to.azimuth, t),
        polar: THREE.MathUtils.lerp(tween.from.polar, tween.to.polar, t),
      });
      if (t >= 1) this.tween = null;
    } else if (this.followId !== null) {
      const position = this.players.position(this.followId);
      if (position) {
        if (this.lastFollow) {
          const delta = position.clone().sub(this.lastFollow);
          delta.y = 0;
          this.controls.target.add(delta);
          this.camera.position.add(delta);
        }
        this.lastFollow = position.clone();
      }
    }

    const ground = this.field.surface(this.controls.target.x, this.controls.target.z, this.exaggeration);
    this.controls.target.y += (ground - this.controls.target.y) * (1 - Math.exp(-dt * 6));
    this.controls.update();

    const floor = this.field.surface(this.camera.position.x, this.camera.position.z, this.exaggeration) + 6;
    if (this.camera.position.y < floor) this.camera.position.y = floor;

    const distance = this.camera.position.distanceTo(this.controls.target);
    const near = THREE.MathUtils.clamp(distance * 0.015, 0.6, 300);
    if (Math.abs(near - this.nearApplied) / near > 0.08) {
      this.camera.near = near;
      this.camera.far = Math.max(60_000, distance * 8);
      this.camera.updateProjectionMatrix();
      this.nearApplied = near;
    }

    const stats = this.terrain?.update(this.camera, this.height);
    this.players.update(dt, this.camera, this.field, this.exaggeration, this.height, this.renderer.getPixelRatio());
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);

    if (now - this.emitted > 120) {
      this.emitted = now;
      const spherical = this.spherical();
      this.events.onCamera?.({
        azimuth: THREE.MathUtils.radToDeg(spherical.azimuth),
        pitch: 90 - THREE.MathUtils.radToDeg(spherical.polar),
        distance: spherical.distance,
      });
      if (stats) {
        const done = stats.baseReady && stats.pending === 0;
        if (done && !this.ready) this.ready = true;
        this.emit(this.ready ? "ready" : "loading", undefined, { loaded: stats.loaded, pending: stats.pending });
      }
    }
  };

  get worldSize(): number {
    return WORLD_SIZE;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    canvas.removeEventListener("dblclick", this.onDoubleClick);
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.controls.dispose();
    this.players.dispose();
    this.terrain?.dispose();
    this.heightTexture?.dispose();
    this.detailTexture?.dispose();
    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.renderer.dispose();
    canvas.remove();
    this.labelRenderer.domElement.remove();
  }
}

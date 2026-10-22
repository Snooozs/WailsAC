import maplibregl, { type GeoJSONSource, type Map as MapLibreMap, type StyleSpecification } from "maplibre-gl";

import { GLOBE_BLUR_RADIUS_KM, type GlobePlayer } from "@/lib/types";

import { COUNTRIES_URL, flagSrc } from "./countries";
import { isFreshJoin } from "./feed";
import { EARTH_KM, circleRing, clusterOnScreen, haversineKm, type Cluster } from "./geometry";
import { GLOBE_STYLE_URL, earthStyle, oklchToRgba } from "./palette";
import { tipContent, vpnNote } from "./tip";

export const WARNING_TRIANGLE_SVG =
  '<svg viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" fill="#f6c23e" stroke="#4a3306" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 9.5v4" stroke="#3a2704" stroke-width="2.2" stroke-linecap="round" fill="none"/><path d="M12 17h.01" stroke="#3a2704" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>';

export type EngineCallbacks = {
  onReady: () => void;
  onError: (message: string) => void;
  /** A single player's circle was clicked. */
  onSelect: (license: string) => void;
  /** A country was clicked while picking. */
  onCountryClick: (code: string) => void;
};

export type EngineElements = {
  /** Sized parent: all screen positions are relative to it. */
  stage: HTMLElement;
  /** Where MapLibre draws. */
  map: HTMLElement;
  /** Layer for the circles and warning triangles (pointer events only on the markers themselves). */
  markers: HTMLElement;
  /** Hover note and the VPN note, positioned by the engine, styled by the page. */
  tip: HTMLElement;
  vpn: HTMLElement;
};

const HOME = { lng: 12, lat: 38 };
const CLUSTER_RADIUS_PX = 9;
const CLUSTER_MAX_ZOOM = 11;
const SPIN_MAX_ZOOM = 3.6;
const SPIN_IDLE_MS = 6000;
const PLAYER_ZOOM = 10.6;
const FOCUS_FLIGHT_MS = 1500;
const GREY = "rgb(104,104,108)";
const GREY_OPACITY = 0.8;
const PICK_LAYERS = ["ctry-pick", "ctry-dim", "ctry-flash", "ctry-sel-fill", "ctry-sel-line"] as const;
const GLOW_OPACITY: Record<string, number> = { "ctry-ok-fill": 0.09, "ctry-ok-glow-line": 0.42, "ctry-ok-line": 0.8 };

const isIn = (codes: string[]) => ["in", ["get", "iso"], ["literal", codes]] as never;
const notIn = (codes: string[]) => ["!", isIn(codes)] as never;

export class GlobeEngine {
  private map: MapLibreMap | null = null;
  private disposed = false;
  private ready = false;
  private width = 1;
  private height = 1;

  private players: GlobePlayer[] = [];
  private shown: Cluster<GlobePlayer>[] = [];
  private markerEls: HTMLDivElement[] = [];
  private clockOffset = 0;
  private selected: string | null = null;
  private dockWanted = false;
  private picking = false;
  private lastInteract = 0;
  private hoverLock = false;
  private tipFor: number | null = null;
  private vpnLicenses: string[] | null = null;

  private allowed: string[] = [];
  private draft: string[] = [];
  private countriesLoaded = false;
  private glowShown: boolean | null = null;
  private glowTimer = 0;
  private hideTimer = 0;

  private raf = 0;
  private lastFrame = performance.now();
  private tick = 0;
  private resizeObserver: ResizeObserver | null = null;
  private teardown: Array<() => void> = [];

  constructor(
    private readonly els: EngineElements,
    private readonly callbacks: EngineCallbacks
  ) {}

  private homeZoom(): number {
    return Math.log2((0.8 * Math.min(this.els.stage.clientHeight, this.els.stage.clientWidth) * Math.PI) / 512);
  }

  private padRight(): number {
    if (this.dockWanted) return Math.min(444, Math.round(this.els.stage.clientWidth * 0.62));
    return this.els.stage.clientWidth > 1000 ? 316 : 0;
  }

  private serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  async init(): Promise<void> {
    const response = await fetch(GLOBE_STYLE_URL);
    if (!response.ok) throw new Error(`The map style could not be loaded (HTTP ${response.status}).`);
    const style = earthStyle((await response.json()) as StyleSpecification);
    if (this.disposed) return;

    const map = new maplibregl.Map({
      container: this.els.map,
      style,
      center: [HOME.lng, HOME.lat],
      zoom: this.homeZoom(),
      minZoom: Math.max(0.2, this.homeZoom() - 0.5),
      maxZoom: 17,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      attributionControl: false,
    });
    this.map = map;
    map.addControl(
      new maplibregl.AttributionControl({
        compact: false,
        customAttribution: '<a href="https://db-ip.com" target="_blank" rel="noreferrer">IP geolocation by DB-IP</a>',
      }),
      "bottom-right"
    );
    map.touchZoomRotate.disableRotation();
    map.setPadding({ top: 0, bottom: 0, left: 0, right: this.padRight() });

    this.resizeObserver = new ResizeObserver(() => {
      map.setPadding({ top: 0, bottom: 0, left: 0, right: this.padRight() });
      map.setMinZoom(Math.max(0.2, this.homeZoom() - 0.5));
      if (!this.lastInteract && map.getZoom() < SPIN_MAX_ZOOM) map.jumpTo({ zoom: this.homeZoom() });
    });
    this.resizeObserver.observe(this.els.stage);

    await new Promise<void>((resolve) => map.once("load", () => resolve()));
    if (this.disposed) return;

    try {
      map.setSky({
        "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.8, 4, 0.8, 6.5, 0],
        "sky-color": oklchToRgba(0.55, 0.13, 250),
        "horizon-color": oklchToRgba(0.78, 0.09, 235),
        "fog-color": oklchToRgba(0.65, 0.09, 242),
        "sky-horizon-blend": 0.7,
        "horizon-fog-blend": 0.6,
        "fog-ground-blend": 0.5,
      });
    } catch {
      // The globe still works without the atmosphere.
    }

    map.addSource("areas", { type: "geojson", data: this.areasData(), tolerance: 0, buffer: 64 });
    const before = map.getLayer("waterway_label") ? "waterway_label" : undefined;
    map.addLayer(
      {
        id: "areas-fill",
        type: "fill",
        source: "areas",
        paint: {
          "fill-color": oklchToRgba(0.5, 0.16, 26, 1),
          "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 8, 0.1, 11, 0.045, 13, 0.015, 14.5, 0],
        },
      },
      before
    );
    map.addLayer(
      {
        id: "areas-line",
        type: "line",
        source: "areas",
        paint: {
          "line-color": oklchToRgba(0.6, 0.15, 26, 1),
          "line-width": 1.3,
          "line-dasharray": [2, 2],
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 8, 0.7, 12, 0.45, 15, 0.22],
        },
      },
      before
    );

    for (const type of ["mousedown", "wheel", "touchstart", "keydown"] as const) {
      const handler = () => {
        this.lastInteract = performance.now();
      };
      this.els.map.addEventListener(type, handler, { passive: true });
      this.teardown.push(() => this.els.map.removeEventListener(type, handler));
    }
    map.on("render", () => this.updateMarkers());
    this.bindMarkerEvents();
    this.addCountryLayers(before);

    this.ready = true;
    this.callbacks.onReady();
    this.raf = requestAnimationFrame(this.spin);
    this.tick = window.setInterval(() => this.updateMarkers(), 1000);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.clearInterval(this.tick);
    window.clearTimeout(this.glowTimer);
    window.clearTimeout(this.hideTimer);
    this.resizeObserver?.disconnect();
    for (const undo of this.teardown) undo();
    this.teardown = [];
    this.els.markers.replaceChildren();
    this.markerEls = [];
    this.map?.remove();
    this.map = null;
  }

  // ------------------------------------------------------------------ players

  private areasData() {
    return {
      type: "FeatureCollection" as const,
      features: this.players.map((player) => ({
        type: "Feature" as const,
        properties: { license: player.license },
        geometry: { type: "Polygon" as const, coordinates: [circleRing(player.lat, player.lon, GLOBE_BLUR_RADIUS_KM)] },
      })),
    };
  }

  /** Online players only; the page decides who is drawn. */
  setPlayers(players: GlobePlayer[]): void {
    this.players = players;
    if (!this.ready || !this.map) return;
    (this.map.getSource("areas") as GeoJSONSource | undefined)?.setData(this.areasData());
    this.updateMarkers();
  }

  /** How far the server's clock is ahead of this browser's, so a join pulses for as long as the server says. */
  setClockOffset(offset: number): void {
    this.clockOffset = offset;
  }

  setSelected(license: string | null): void {
    this.selected = license;
    this.updateMarkers();
  }

  private occluded(lng: number, lat: number): boolean {
    const map = this.map!;
    try {
      const transform = map.transform as unknown as { isLocationOccluded?: (location: maplibregl.LngLat) => boolean };
      if (transform.isLocationOccluded) return transform.isLocationOccluded(new maplibregl.LngLat(lng, lat));
    } catch {
      // Fall back to the distance test below.
    }
    const center = map.getCenter();
    return haversineKm(center.lat, center.lng, lat, lng) / EARTH_KM > 1.3;
  }

  private updateMarkers(): void {
    const map = this.map;
    if (!this.ready || !map) return;
    this.width = this.els.stage.clientWidth;
    this.height = this.els.stage.clientHeight;
    const zoom = map.getZoom();
    const visible: { item: GlobePlayer; x: number; y: number }[] = [];
    for (const player of this.players) {
      if (this.occluded(player.lon, player.lat)) continue;
      const point = map.project([player.lon, player.lat]);
      if (point.x < -60 || point.y < -60 || point.x > this.width + 60 || point.y > this.height + 60) continue;
      visible.push({ item: player, x: point.x, y: point.y });
    }
    const clusters = clusterOnScreen(visible, zoom < CLUSTER_MAX_ZOOM ? CLUSTER_RADIUS_PX : 0);
    this.shown = clusters;
    const now = this.serverNow();
    for (let index = 0; index < clusters.length; index += 1) {
      const cluster = clusters[index]!;
      let element = this.markerEls[index];
      if (!element) {
        element = document.createElement("div");
        element.innerHTML =
          '<span class="gl-pulse"></span><span class="gl-bub"></span>'
          + `<button class="gl-vpn" type="button" aria-label="VPN detected">${WARNING_TRIANGLE_SVG}</button>`;
        element.dataset.index = String(index);
        this.els.markers.appendChild(element);
        this.markerEls[index] = element;
      }
      element.style.display = "";
      element.style.setProperty("--s", "12px");
      element.style.transform = `translate(${cluster.x.toFixed(1)}px,${cluster.y.toFixed(1)}px)`;
      element.className =
        "gl-mk"
        + (cluster.members.some((member) => isFreshJoin(now, member.joinedAt)) ? " fresh" : "")
        + (cluster.members.some((member) => member.license === this.selected) ? " sel" : "")
        + (cluster.members.some((member) => member.vpn === true) ? " has-vpn" : "");
    }
    for (let index = clusters.length; index < this.markerEls.length; index += 1) this.markerEls[index]!.style.display = "none";
    if (this.tipFor !== null) this.placeTip(this.tipFor);
    this.placeVpnNote();
  }

  // ------------------------------------------------------------------ hover note and VPN note

  private fillTip(cluster: Cluster<GlobePlayer>): void {
    const content = tipContent(cluster.members, this.serverNow());
    const tip = this.els.tip;
    tip.replaceChildren();
    const line = (className: string, text: string) => {
      const element = document.createElement("div");
      element.className = className;
      element.textContent = text;
      return element;
    };
    const flag = (code: string) => {
      const image = document.createElement("img");
      image.className = "gl-flag";
      image.src = flagSrc(code);
      image.alt = code;
      image.width = 22;
      image.height = 16;
      image.draggable = false;
      image.onerror = () => image.remove();
      return image;
    };
    if (content.kind === "single") {
      const title = line("t1", content.name);
      title.prepend(flag(content.country));
      tip.append(title, line("t2", content.area), line("t3", content.joined));
    } else {
      tip.append(line("t1", content.title));
      for (const row of content.rows) {
        const element = line("t2", row.label);
        element.prepend(flag(row.country), "  ");
        tip.append(element);
      }
      tip.append(line("t3", content.hint));
    }
  }

  private placeTip(index: number): void {
    const cluster = this.shown[index];
    const tip = this.els.tip;
    if (!cluster) {
      tip.classList.remove("on");
      return;
    }
    const x = Math.min(this.width - tip.offsetWidth - 10, Math.max(10, cluster.x + 20));
    const y = Math.min(this.height - tip.offsetHeight - 10, Math.max(10, cluster.y - tip.offsetHeight / 2));
    tip.style.transform = `translate(${x}px,${y}px)`;
  }

  private toggleVpnNote(cluster: Cluster<GlobePlayer>): void {
    const licenses = cluster.members.filter((member) => member.vpn === true).map((member) => member.license);
    if (licenses.length === 0) return;
    if (this.vpnLicenses && this.vpnLicenses.length === licenses.length && licenses.every((license) => this.vpnLicenses!.includes(license))) {
      this.closeVpnNote();
      return;
    }
    this.vpnLicenses = licenses;
    const note = this.els.vpn;
    note.innerHTML = WARNING_TRIANGLE_SVG;
    const text = document.createElement("span");
    text.textContent = vpnNote(licenses.length);
    note.appendChild(text);
    this.placeVpnNote();
  }

  closeVpnNote(): void {
    this.vpnLicenses = null;
    this.els.vpn.classList.remove("on");
  }

  private placeVpnNote(): void {
    if (!this.vpnLicenses) return;
    const note = this.els.vpn;
    const cluster = this.shown.find((entry) => entry.members.some((member) => this.vpnLicenses!.includes(member.license)));
    if (!cluster) {
      note.classList.remove("on");
      return;
    }
    note.classList.add("on");
    const x = Math.min(this.width - note.offsetWidth - 10, Math.max(10, cluster.x + 12));
    const y = Math.min(this.height - note.offsetHeight - 10, Math.max(10, cluster.y - note.offsetHeight - 16));
    note.style.transform = `translate(${x}px,${y}px)`;
  }

  private bindMarkerEvents(): void {
    const markers = this.els.markers;
    const over = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      const element = target.closest<HTMLElement>(".gl-mk");
      if (!element || target.closest(".gl-vpn")) return;
      const index = Number(element.dataset.index);
      const cluster = this.shown[index];
      if (!cluster) return;
      this.tipFor = index;
      this.hoverLock = true;
      this.fillTip(cluster);
      this.els.tip.classList.add("on");
      this.placeTip(index);
    };
    const out = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest(".gl-mk")) return;
      this.tipFor = null;
      this.hoverLock = false;
      this.els.tip.classList.remove("on");
    };
    const click = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const element = target.closest<HTMLElement>(".gl-mk");
      if (!element) return;
      const cluster = this.shown[Number(element.dataset.index)];
      if (!cluster) return;
      if (target.closest(".gl-vpn")) {
        this.toggleVpnNote(cluster);
        return;
      }
      this.tipFor = null;
      this.hoverLock = false;
      this.els.tip.classList.remove("on");
      if (cluster.members.length === 1) {
        this.callbacks.onSelect(cluster.members[0]!.license);
        return;
      }
      this.lastInteract = performance.now() + 6000;
      const bounds = new maplibregl.LngLatBounds();
      for (const member of cluster.members) bounds.extend([member.lon, member.lat]);
      this.map?.fitBounds(bounds, {
        padding: { top: 90, bottom: 90, left: 90, right: 90 + this.padRight() },
        maxZoom: 12,
        duration: 1600,
        essential: true,
      });
    };
    const outside = (event: PointerEvent) => {
      if (this.vpnLicenses && !(event.target as HTMLElement).closest(".gl-vpn")) this.closeVpnNote();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.vpnLicenses) this.closeVpnNote();
    };
    markers.addEventListener("pointerover", over);
    markers.addEventListener("pointerout", out);
    markers.addEventListener("click", click);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    this.teardown.push(() => {
      markers.removeEventListener("pointerover", over);
      markers.removeEventListener("pointerout", out);
      markers.removeEventListener("click", click);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    });
  }

  // ------------------------------------------------------------------ camera

  private spin = (now: number): void => {
    const map = this.map;
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.ready && map && !this.picking && map.getZoom() < SPIN_MAX_ZOOM && now - this.lastInteract > SPIN_IDLE_MS && !this.hoverLock && !document.hidden) {
      const center = map.getCenter();
      map.setCenter([center.lng + 0.7 * dt, center.lat]);
    }
    this.raf = requestAnimationFrame(this.spin);
  };

  private flyTo(lng: number, lat: number, zoom: number, ms: number): void {
    this.lastInteract = performance.now() + ms + 3000;
    this.map?.flyTo({
      center: [lng, lat],
      zoom,
      duration: ms,
      essential: true,
      padding: { top: 0, bottom: 0, left: 0, right: this.padRight() },
    });
  }

  zoomIn(): void {
    this.map?.zoomIn({ duration: 400 });
  }

  zoomOut(): void {
    this.map?.zoomOut({ duration: 400 });
  }

  goHome(ms = 1600): void {
    this.flyTo(HOME.lng, HOME.lat, this.homeZoom(), ms);
  }

  /** Flies to a player and reports once there (or after a grace period), keeping the globe clear of the window that opens next. */
  focus(lat: number, lon: number, arrived: () => void): void {
    this.dockWanted = true;
    this.flyTo(lon, lat, PLAYER_ZOOM, FOCUS_FLIGHT_MS);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      arrived();
    };
    this.map?.once("moveend", finish);
    window.setTimeout(finish, FOCUS_FLIGHT_MS + 500);
  }

  releaseFocus(): void {
    this.dockWanted = false;
    this.map?.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: this.padRight() }, duration: 450 });
  }

  // ------------------------------------------------------------------ countries

  private addCountryLayers(before: string | undefined): void {
    const map = this.map!;
    map.addSource("countries", { type: "geojson", data: COUNTRIES_URL });
    const base = { source: "countries", layout: { visibility: "none" as const } };
    const red = oklchToRgba(0.55, 0.17, 26, 1);
    map.addLayer({ ...base, id: "ctry-pick", type: "fill", paint: { "fill-color": "#000", "fill-opacity": 0.01 } }, before);
    map.addLayer({ ...base, id: "ctry-dim", type: "fill", filter: notIn([]), paint: { "fill-color": GREY, "fill-opacity": 0 } }, before);
    map.addLayer({ ...base, id: "ctry-flash", type: "fill", filter: ["==", ["get", "iso"], ""], paint: { "fill-color": GREY, "fill-opacity": 0 } }, before);
    map.addLayer({ ...base, id: "ctry-sel-fill", type: "fill", filter: isIn([]), paint: { "fill-color": red, "fill-opacity": 0 } }, before);
    map.addLayer({ ...base, id: "ctry-sel-line", type: "line", filter: isIn([]), paint: { "line-color": oklchToRgba(0.86, 0.1, 28, 1), "line-width": 2, "line-opacity": 0 } }, before);
    const glow = { ...base, filter: isIn([]) };
    map.addLayer({ ...glow, id: "ctry-ok-fill", type: "fill", paint: { "fill-color": red, "fill-opacity": 0 } }, "ctry-dim");
    map.addLayer({ ...glow, id: "ctry-ok-glow-line", type: "line", paint: { "line-color": oklchToRgba(0.62, 0.2, 27, 1), "line-width": 8, "line-blur": 8, "line-opacity": 0 } }, "ctry-dim");
    map.addLayer({ ...glow, id: "ctry-ok-line", type: "line", paint: { "line-color": oklchToRgba(0.7, 0.17, 27, 1), "line-width": 1.2, "line-opacity": 0 } }, "ctry-dim");
    this.countriesLoaded = true;

    map.on("click", (event) => {
      if (!this.picking) return;
      const feature = map.queryRenderedFeatures(event.point, { layers: ["ctry-pick"] })[0];
      const code = feature?.properties?.iso;
      if (typeof code === "string") this.callbacks.onCountryClick(code);
    });
    map.on("zoomend", () => this.syncGlow());
    this.syncDraftFilters();
    this.syncGlow(true);
    if (this.picking) this.showPicking(true);
  }

  /** Opacity changes run as map transitions, so the grey fades in and out instead of switching. */
  private fade(id: string, value: number, ms: number): void {
    const map = this.map;
    if (!map?.getLayer(id)) return;
    const property = id.endsWith("line") ? "line-opacity" : "fill-opacity";
    map.setPaintProperty(id, `${property}-transition`, { duration: ms, delay: 0 });
    map.setPaintProperty(id, property, value);
  }

  setAllowed(codes: string[]): void {
    this.allowed = codes;
    this.syncGlow(true);
  }

  setDraft(codes: string[]): void {
    this.draft = codes;
    this.syncDraftFilters();
  }

  setPicking(on: boolean): void {
    if (this.picking === on) return;
    this.picking = on;
    if (on) {
      this.closeVpnNote();
      if (this.dockWanted) this.releaseFocus();
      if (this.map && this.map.getZoom() > 3.4) this.goHome(1400);
      this.lastInteract = performance.now() + 36e5;
      this.syncDraftFilters();
      this.syncGlow();
    } else {
      this.lastInteract = performance.now();
      this.syncGlow(true);
    }
    this.showPicking(on);
  }

  private syncDraftFilters(): void {
    const map = this.map;
    if (!this.countriesLoaded || !map) return;
    map.setFilter("ctry-dim", notIn(this.draft));
    map.setFilter("ctry-sel-fill", isIn(this.draft));
    map.setFilter("ctry-sel-line", isIn(this.draft));
  }

  /** Saved countries glow only in normal mode and while a country still reads as a shape. */
  private syncGlow(force = false): void {
    const map = this.map;
    if (!this.countriesLoaded || !map) return;
    const show = !this.picking && this.allowed.length > 0 && map.getZoom() < 8.5;
    if (!force && show === this.glowShown) return;
    this.glowShown = show;
    window.clearTimeout(this.glowTimer);
    const layers = Object.keys(GLOW_OPACITY);
    for (const id of layers) map.setFilter(id, isIn(this.allowed));
    if (show) {
      for (const id of layers) map.setLayoutProperty(id, "visibility", "visible");
      requestAnimationFrame(() => {
        for (const id of layers) this.fade(id, GLOW_OPACITY[id]!, 700);
      });
    } else {
      for (const id of layers) this.fade(id, 0, 350);
      this.glowTimer = window.setTimeout(() => {
        if (!this.map) return;
        for (const id of layers) this.map.setLayoutProperty(id, "visibility", "none");
      }, 420);
    }
  }

  /** A freshly picked country keeps its grey for one more moment and fades it out. */
  flashCountry(code: string): void {
    const map = this.map;
    if (!this.countriesLoaded || !map) return;
    map.setFilter("ctry-flash", ["==", ["get", "iso"], code]);
    map.setPaintProperty("ctry-flash", "fill-opacity-transition", { duration: 0, delay: 0 });
    map.setPaintProperty("ctry-flash", "fill-opacity", GREY_OPACITY);
    requestAnimationFrame(() => requestAnimationFrame(() => this.fade("ctry-flash", 0, 700)));
  }

  private showPicking(on: boolean): void {
    const map = this.map;
    if (!this.countriesLoaded || !map) return;
    window.clearTimeout(this.hideTimer);
    if (on) {
      for (const id of PICK_LAYERS) map.setLayoutProperty(id, "visibility", "visible");
      requestAnimationFrame(() => {
        this.fade("ctry-dim", GREY_OPACITY, 500);
        this.fade("ctry-sel-fill", 0.16, 500);
        this.fade("ctry-sel-line", 1, 500);
      });
    } else {
      this.fade("ctry-dim", 0, 350);
      this.fade("ctry-flash", 0, 0);
      this.fade("ctry-sel-fill", 0, 350);
      this.fade("ctry-sel-line", 0, 350);
      this.hideTimer = window.setTimeout(() => {
        if (this.picking || !this.map) return;
        for (const id of PICK_LAYERS) this.map.setLayoutProperty(id, "visibility", "none");
      }, 450);
    }
  }
}

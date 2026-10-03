"use client";

import L from "leaflet";
import "leaflet-defaulticon-compatibility";
import "leaflet-defaulticon-compatibility/dist/leaflet-defaulticon-compatibility.css";
import "leaflet/dist/leaflet.css";
import { MapContainer, Marker, Popup, TileLayer } from "react-leaflet";

import { LivePlayerStatusBadge } from "@/components/status-badge";
import { MAP_BOUNDS, MAP_MAX_ZOOM, MAP_STYLES, MAP_TILE_SIZE, gtaToLeaflet, type MapStyleId } from "@/lib/map/coordinate-utils";
import { formatGtaHash, formatGtaModelName, getGtaModel } from "@/lib/gta-model-lookup";
import type { LivePlayerState } from "@/lib/types";

// CRS.Simple with an identity transform: our tiles are already laid out in plain pixel space
// (via gtaToLeaflet), no lat/lng projection needed.
const GTA_CRS = L.extend({}, L.CRS.Simple, {
  transformation: new L.Transformation(1, 0, 1, 0),
});

const STATUS_COLORS: Record<LivePlayerState["status"], string> = {
  ON_FOOT: "#94a3b8",
  IN_VEHICLE: "#0ea5e9",
  SWIMMING: "#0ea5e9",
  DEAD: "#ef4444",
};

function playerIcon(status: LivePlayerState["status"]) {
  return L.divIcon({
    html: `<div style="background-color:${STATUS_COLORS[status]};width:16px;height:16px;border-radius:9999px;border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,0.5)"></div>`,
    className: "",
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

export function GtaMap({ players, style }: { players: LivePlayerState[]; style: MapStyleId }) {
  return (
    <MapContainer
      center={gtaToLeaflet(0, 0)}
      zoom={2}
      crs={GTA_CRS}
      minZoom={0}
      maxZoom={MAP_MAX_ZOOM}
      maxBounds={MAP_BOUNDS}
      maxBoundsViscosity={1.0}
      style={{ height: "100%", width: "100%" }}
      attributionControl={false}
    >
      <TileLayer
        url={MAP_STYLES[style].tileUrl}
        tileSize={MAP_TILE_SIZE}
        noWrap
        bounds={MAP_BOUNDS}
      />
      {players.map((player) => (
        <Marker key={player.id} position={gtaToLeaflet(player.position.x, player.position.y)} icon={playerIcon(player.status)}>
          <Popup>
            <div className="space-y-1 text-sm">
              {(() => {
                const weaponModel = getGtaModel(player.weapon, "weapons");
                const vehicleModel = getGtaModel(player.vehicle?.model, "vehicles");
                return (
                  <>
              <p className="font-semibold">{player.name}</p>
              <LivePlayerStatusBadge status={player.status} />
              <p className="text-xs text-muted-foreground">
                Health {player.health} · Ping {player.ping}ms
                {player.speed !== undefined ? ` · ${player.speed.toFixed(1)} m/s` : ""}
              </p>
              {player.weapon && (
                <div className="flex flex-col text-xs text-muted-foreground">
                  <span>{formatGtaModelName(weaponModel) ?? "Unbekannte Waffe"}{player.ammo !== undefined ? ` · ${player.ammo} Schuss` : ""}</span>
                  <span className="font-mono text-[10px]">Hash: {formatGtaHash(player.weapon)}</span>
                </div>
              )}
              {player.vehicle && (
                <div className="flex flex-col text-xs text-muted-foreground">
                  <span>{formatGtaModelName(vehicleModel) ?? "Unbekanntes Fahrzeug"}</span>
                  {player.vehicle.model && <span className="font-mono text-[10px]">Hash: {formatGtaHash(player.vehicle.model)}</span>}
                  <span>
                   {player.vehicle.speed !== undefined ? ` · ${player.vehicle.speed.toFixed(1)} m/s` : ""}
                   {player.vehicle.health !== undefined ? ` · ${player.vehicle.health} HP` : ""}
                  </span>
                </div>
              )}
              <p className="font-mono text-xs text-muted-foreground">
                {player.position.x.toFixed(0)}, {player.position.y.toFixed(0)}, {player.position.z.toFixed(0)}
              </p>
                  </>
                );
              })()}
            </div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}

// The world map's state and the positions on it: which map the interface shows (cosmic, world,
// a continent, a zone) and where units stand on it, as fractions of the map's width and height.
//
// WorldMapArea.dbc (3.3.5a, 11 fields): 0 id, 1 map, 2 area (AreaTable; 0 for a continent's own
// map), 3 the map's file name ("Elwynn", "Azeroth"), 4 left (the largest world y), 5 right (the
// smallest y), 6 top (the largest world x), 7 bottom (the smallest x), 8 display map, 9 default
// dungeon floor, 10 parent. A position on it: x = (left − y) / (left − right), y = (top − x) /
// (top − bottom). Checked: Northshire Abbey comes out at about 0.48, 0.42 of Elwynn, where the
// client's map puts it.
// Continents by the interface's index: 1 Kalimdor (map 1), 2 Eastern Kingdoms (0), 3 Outland (530),
// 4 Northrend (571); 0 the world, −1 the cosmic map. A continent's zones are its WorldMapArea rows
// with an area, sorted by their names in the session's language (GetMapZones' order).
// WorldMapOverlay.dbc (17 fields): 0 id, 1 the WorldMapArea it paints, 2–5 its areas, 6–7 the map
// point, 8 texture name, 9–10 its size, 11–12 its offset; shown when one of its areas is explored
// (AreaTable's explore bit set in the player's PLAYER_EXPLORED_ZONES fields). GetMapOverlayInfo gives
// the texture as "Interface\WorldMap\<map>\<name>", FrameXML adds the piece's number.
// Not built yet: dungeon levels, landmarks, the world and cosmic maps' own pictures.

import type { Dbc } from "../data/Dbc.ts";

export const CONTINENT_MAPS = [1, 0, 530, 571];

export interface MapArea { id: number; map: number; area: number; file: string; left: number; right: number; top: number; bottom: number }

export interface MapOverlay { mapArea: number; areas: number[]; texture: string; width: number; height: number; offsetX: number; offsetY: number; pointX: number; pointY: number }

export interface WorldMapHost {
  /** An area's name in the session's language (AreaTable). */
  areaName(area: number): string;
  /** A map's name in the session's language (Map.dbc). */
  mapName(map: number): string;
  /** Where the player is: map, area (zone), world x and y. */
  player(): { map: number; zone: number; x: number; y: number } | undefined;
  emit(event: string): void;
  /** Whether the player has explored an area (its AreaTable explore bit). */
  explored?(area: number): boolean;
}

export class WorldMap {
  readonly #host: WorldMapHost;
  readonly areas: MapArea[] = [];
  readonly #overlays: MapOverlay[] = [];
  /** The map shown: continent index (−1 cosmic, 0 world, 1–4) and zone index in its sorted list (0: the continent). */
  continent = 0;
  zone = 0;

  constructor(host: WorldMapHost, table: Dbc, overlays?: Dbc) {
    this.#host = host;
    if (overlays) {
      for (let row = 0; row < overlays.recordCount; row++) {
        this.#overlays.push({
          mapArea: overlays.u32(row, 1), areas: [2, 3, 4, 5].map((field) => overlays.u32(row, field)).filter(Boolean),
          pointX: overlays.u32(row, 6), pointY: overlays.u32(row, 7), texture: overlays.string(row, 8),
          width: overlays.u32(row, 9), height: overlays.u32(row, 10), offsetX: overlays.u32(row, 11), offsetY: overlays.u32(row, 12),
        });
      }
    }
    for (let row = 0; row < table.recordCount; row++) {
      this.areas.push({
        id: table.u32(row, 0), map: table.u32(row, 1), area: table.u32(row, 2), file: table.string(row, 3),
        left: table.f32(row, 4), right: table.f32(row, 5), top: table.f32(row, 6), bottom: table.f32(row, 7),
      });
    }
  }

  /** A continent's zones in GetMapZones' order. */
  zones(continent: number): MapArea[] {
    const map = CONTINENT_MAPS[continent - 1];
    if (map === undefined) return [];
    return this.areas.filter((area) => area.map === map && area.area !== 0)
      .sort((a, b) => this.#host.areaName(a.area).localeCompare(this.#host.areaName(b.area)));
  }

  /** The map area shown now: a zone, a continent's own map, or none (world, cosmic). */
  current(): MapArea | undefined {
    if (this.continent <= 0) return undefined;
    if (this.zone > 0) return this.zones(this.continent)[this.zone - 1];
    const map = CONTINENT_MAPS[this.continent - 1];
    return this.areas.find((area) => area.map === map && area.area === 0);
  }

  /** SetMapToCurrentZone: the player's zone (else its continent). */
  toCurrentZone(): void {
    const player = this.#host.player();
    if (!player) return;
    const continent = CONTINENT_MAPS.indexOf(player.map) + 1;
    this.continent = continent;
    const zones = this.zones(continent);
    this.zone = zones.findIndex((area) => area.area === player.zone) + 1;
    this.#host.emit("WORLD_MAP_UPDATE");
  }

  /** SetMapZoom(continent, zone). */
  zoom(continent: number, zone = 0): void {
    this.continent = continent;
    this.zone = continent > 0 ? zone : 0;
    this.#host.emit("WORLD_MAP_UPDATE");
  }

  /** ZoomOut: a zone to its continent, a continent to the world. */
  zoomOut(): void {
    if (this.zone > 0) this.zone = 0;
    else if (this.continent > 0) this.continent = 0;
    else this.continent = -1;
    this.#host.emit("WORLD_MAP_UPDATE");
  }

  /** A world position as fractions of the map shown; 0, 0 when it is not on it. */
  position(map: number, x: number, y: number): [number, number] {
    const area = this.current();
    if (!area || area.map !== map) return [0, 0];
    const px = (area.left - y) / (area.left - area.right);
    const py = (area.top - x) / (area.top - area.bottom);
    return px < 0 || px > 1 || py < 0 || py > 1 ? [0, 0] : [px, py];
  }

  /** The map shown's overlays the player has explored, with their full texture name. */
  overlays(): MapOverlay[] {
    const area = this.current();
    if (!area) return [];
    return this.#overlays
      .filter((overlay) => overlay.mapArea === area.id && overlay.texture && overlay.areas.some((each) => this.#host.explored?.(each)))
      .map((overlay) => ({ ...overlay, texture: `Interface\\WorldMap\\${area.file}\\${overlay.texture}` }));
  }

  continents(): string[] {
    return CONTINENT_MAPS.map((map) => this.#host.mapName(map));
  }
}

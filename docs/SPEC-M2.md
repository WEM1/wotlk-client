# Milestone 2 — The 3D world

**Status:** Draft, started 19 Nov 2026 while the owner was away (see NIGHT-REPORT.md). The
recommendations in §3 are being followed for now; each is the owner's to confirm or change.

## 1. Goal

The character stands in the world the native client draws, and moves through it with the server
agreeing: terrain with its textures, water, buildings (WMO), doodads and creatures (M2), the player's
own model, the other units the server shows, a third-person camera, and the loading screen between
maps. Milestone 3 (targeting, spells, combat) builds on it; boss training needs all of it.

## 2. Sources

- The client's own files from the MPQ chain, served raw by the gateway as in M1 (`World\`,
  `Tileset\`, `Textures\`, `Character\`, `Creature\`, `Item\`, `Spells\`, `Environments\`,
  `XTextures\`, `Dungeons\`), parsed in the browser.
- Formats and engine behaviour: Onixaz/benilla-wotlk (Rust, 3.3.5a, traced from `Wow.exe`) first,
  Kelsidavis/WoWee (C++, 3.3.5a, MIT with a no-commercial-games restriction) for structure, checked
  against the native client at `F:\Wow\wow_second` (AGENTS.md).
- Positions and movement: the server's update objects and movement packets (AzerothCore source).

## 3. Decisions (recommended; followed until the owner decides)

1. **Rendering:** WebGL2 on the page's one canvas; the world is drawn first, the interface over it.
   *Recommended* (one context, the interface renderer already uses it). WebGPU later if needed.
2. **Parsing in the browser,** with the heavy parts (ADT meshes, M2/WMO geometry) in a worker so
   frames stay under 50 ms. *Recommended.*
3. **Order of work:** terrain → camera and movement → WMO → M2 doodads → the player's model → other
   units → liquids, sky and light → loading screen. Each step is checked in the browser against the
   live server before the next.
4. **Collision:** terrain height first; WMO and M2 collision follow in this milestone.

## 4. World coordinates

The server's positions are world coordinates (x north, y west, z up). A map is 64 × 64 ADT tiles of
533.333 yards; tile (x, y) covers world x from 17066.666 − (y + 1) · 533.333 and the same for y with
the tile's x index (WoWee `terrain_mesh.cpp`, benilla-wotlk `benilla-adt`). Each tile has 16 × 16
chunks (MCNK) of 9 × 9 + 8 × 8 height vertices.

## 5. Acceptance

- In Northshire (deDE and enGB) the terrain, its textures, the abbey (WMO) and the trees (M2) are
  where the native client draws them: compared by screenshot from the same position and camera.
- Walking with W/A/S/D and the mouse: the server agrees (other clients see the character move; no
  rubber-banding), and the character follows the ground.
- The Hearthstone's teleport and a map change show the loading screen and the new place.
- Frame time while walking: under 50 ms on this machine, measured with `tools/agent.ts perf`.

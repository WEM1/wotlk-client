// The client's outdoor light, fog and sky colours: Light.dbc, LightIntBand.dbc, LightFloatBand.dbc.
//
// Light.dbc (3.3.5a, 15 fields): 0 id, 1 map, 2–4 position, 5 inner and 6 outer radius, 7–14 the
// LightParams rows (7 clear weather; underwater, storm and death follow). Positions and radii are in
// thirty-sixths of a yard on the map grid's axes (TransformMapCoord, Wow.exe 0x7EAF60): world x =
// 17066.67 − field 4 / 36, world y = 17066.67 − field 2 / 36, height = field 3 / 36, radii / 36. Wow.exe
// leaves out the 17066.67 in a dungeon, but it transforms the table once at start (ClientDBInitialize),
// before any map, so the offset always applies; a light at 0, 0, 0 it leaves untouched. Checked
// against the data here: Stormwind, Ironforge, Tirisfal and Duskwood fall inside their own lights.
// A light at 0, 0, 0 with no radius is the map's own (its sky everywhere else; Northshire has only
// that one).
//
// LightIntBand (18 colour channels per LightParams row) and LightFloatBand (6 float channels): the
// row for LightParams p, channel c has id (p − 1) × n + c + 1 (LoadLightIntBand 0x7EBF30, the float
// one 0x7EBF90; 15300 = 850 × 18 rows). Fields: 1 key count, 2–17 key times in half minutes
// (0–2879), 18–33 values: colours 0x00RRGGBB, floats. Channels (LoadLightingBands 0x7EBFF0): colour
// 0 direct (sun) light, 1 ambient, 2–7 the six sky colours (7 is the fog colour; by wowdev
// LightIntBand: 2 sky top, 3 sky middle, 4 and 5 sky bands, 6 smog), 8 shadow, 9–13 sun and clouds,
// 14–17 water (by wowdev: 14 and 15 ocean near and far, 16 and 17 river near and far); float 0 fog
// end (divided by 36, 0x7EAEF0), 1 fog start as a fraction of the end (clamped to ±1). LightParams.dbc 5–8:
// the water's alpha shallow and deep, the ocean's shallow and deep.
// Between keys the values are linear, wrapping over midnight.
//
// How several lights mix (here: the map's light, then each light the position is in, from the
// largest down, each over the last by its weight: 1 inside the inner radius, falling to 0 at the
// outer) follows the usual reading of the client; it is not traced from Wow.exe.

import { Dbc } from "./Dbc.ts";

const ZERO_POINT = 17066.666;
const UNITS_PER_YARD = 36;
const COLOR_CHANNELS = 18;
const FLOAT_CHANNELS = 6;
const HALF_MINUTES_PER_DAY = 2880;

export const LIGHT_FILES = ["Light.dbc", "LightIntBand.dbc", "LightFloatBand.dbc", "LightParams.dbc"] as const;

type Rgb = [number, number, number];

/** The light at a place and time of day. */
export interface OutdoorLight {
  direct: Rgb;
  ambient: Rgb;
  fogColor: Rgb;
  skyTop: Rgb;
  skyMiddle: Rgb;
  skyBand1: Rgb;
  skyBand2: Rgb;
  smog: Rgb;
  /** Yards from the eye. */
  fogStart: number;
  fogEnd: number;
  /** Water colours near (shallow) and far (deep), and their alpha; the same for the ocean. */
  riverNear: Rgb;
  riverFar: Rgb;
  oceanNear: Rgb;
  oceanFar: Rgb;
  /** [shallow, deep] alpha of rivers and lakes, and of the ocean. */
  riverAlpha: [number, number];
  oceanAlpha: [number, number];
}

interface Band { times: number[]; values: number[] }

/** A light's LightParams per slot (Light.dbc 7–14): 0 clear, 1 clear underwater, 2 storm, 3 storm underwater, 4 death (the ghost's). */
interface LightVolume { map: number; x: number; y: number; z: number; inner: number; outer: number; params: number[] }
const SLOT_CLEAR = 0, SLOT_DEATH = 4;

export class LightTables {
  readonly #lights: LightVolume[] = [];
  readonly #colors: Dbc;
  readonly #floats: Dbc;
  readonly #params: Dbc;

  constructor(tables: Readonly<Record<(typeof LIGHT_FILES)[number], Dbc>>) {
    const light = tables["Light.dbc"];
    for (let row = 0; row < light.recordCount; row++) {
      this.#lights.push({
        map: light.u32(row, 1),
        x: ZERO_POINT - light.f32(row, 4) / UNITS_PER_YARD,
        y: ZERO_POINT - light.f32(row, 2) / UNITS_PER_YARD,
        z: light.f32(row, 3) / UNITS_PER_YARD,
        inner: light.f32(row, 5) / UNITS_PER_YARD,
        outer: light.f32(row, 6) / UNITS_PER_YARD,
        params: [0, 1, 2, 3, 4].map((slot) => light.u32(row, 7 + slot)),
      });
    }
    this.#colors = tables["LightIntBand.dbc"];
    this.#floats = tables["LightFloatBand.dbc"];
    this.#params = tables["LightParams.dbc"];
  }

  static async load(read: (path: string) => Promise<Uint8Array | undefined>): Promise<LightTables> {
    const tables = await Promise.all(LIGHT_FILES.map(async (file) => {
      const path = `DBFilesClient\\${file}`;
      const bytes = await read(path);
      if (!bytes) throw new Error(`The client has no ${path}`);
      return [file, new Dbc(bytes, file)] as const;
    }));
    return new LightTables(Object.fromEntries(tables) as Record<(typeof LIGHT_FILES)[number], Dbc>);
  }

  /**
   * The light on `map` at a world position, `halfMinutes` after midnight; undefined for a map
   * without lights. A ghost sees the death slot (benilla-wotlk light.rs: the ghost wins outright; an
   * unset slot falls back to clear).
   */
  at(map: number, x: number, y: number, z: number, halfMinutes: number, ghost = false): OutdoorLight | undefined {
    const params = (light: LightVolume) => (ghost && light.params[SLOT_DEATH]) || light.params[SLOT_CLEAR]!;
    const own = this.#lights.find((light) => light.map === map && light.outer === 0 && light.x === ZERO_POINT && light.y === ZERO_POINT);
    const local = this.#lights
      .filter((light) => light.map === map && light.outer > 0)
      .map((light) => ({ light, distance: Math.hypot(light.x - x, light.y - y, light.z - z) }))
      .filter((each) => each.distance < each.light.outer)
      .sort((a, b) => b.light.outer - a.light.outer);
    let result = own ? this.#sample(params(own), halfMinutes) : undefined;
    for (const { light, distance } of local) {
      const weight = distance <= light.inner ? 1 : 1 - (distance - light.inner) / Math.max(1e-3, light.outer - light.inner);
      const sampled = this.#sample(params(light), halfMinutes);
      result = result ? mixLight(result, sampled, weight) : sampled;
    }
    return result;
  }

  #sample(params: number, halfMinutes: number): OutdoorLight {
    const color = (channel: number) => colorAt(this.#band(this.#colors, (params - 1) * COLOR_CHANNELS + channel + 1, true), halfMinutes);
    const float = (channel: number, fallback: number) => {
      const band = this.#band(this.#floats, (params - 1) * FLOAT_CHANNELS + channel + 1, false);
      return band.times.length ? valueAt(band, halfMinutes) : fallback;
    };
    const fogEnd = float(0, 18000) / UNITS_PER_YARD;
    const row = this.#params.row(params);
    const alpha = (field: number, fallback: number) => (row === undefined ? fallback : this.#params.f32(row, field));
    return {
      direct: color(0), ambient: color(1), skyTop: color(2), skyMiddle: color(3), skyBand1: color(4), skyBand2: color(5),
      smog: color(6), fogColor: color(7), fogStart: fogEnd * float(1, 0.25), fogEnd,
      oceanNear: color(14), oceanFar: color(15), riverNear: color(16), riverFar: color(17),
      riverAlpha: [alpha(5, 0.5), alpha(6, 1)], oceanAlpha: [alpha(7, 0.75), alpha(8, 1)],
    };
  }

  #band(table: Dbc, id: number, colors: boolean): Band {
    const row = table.row(id);
    if (row === undefined) return { times: [], values: [] };
    const count = Math.min(16, table.u32(row, 1));
    const times: number[] = [];
    const values: number[] = [];
    for (let key = 0; key < count; key++) {
      times.push(table.u32(row, 2 + key) % HALF_MINUTES_PER_DAY);
      values.push(colors ? table.u32(row, 18 + key) : table.f32(row, 18 + key));
    }
    return { times, values };
  }
}

/** Between the keys around `time`, wrapping over midnight; a fraction 0–1 and the two keys. */
function between(times: readonly number[], time: number): [number, number, number] {
  const count = times.length;
  if (count === 1) return [0, 0, 0];
  let next = times.findIndex((each) => time < each);
  if (next < 0) next = 0;
  const previous = (next - 1 + count) % count;
  const start = times[previous]!;
  const span = (times[next]! - start + HALF_MINUTES_PER_DAY) % HALF_MINUTES_PER_DAY || HALF_MINUTES_PER_DAY;
  const elapsed = (time - start + HALF_MINUTES_PER_DAY) % HALF_MINUTES_PER_DAY;
  return [previous, next, Math.min(1, elapsed / span)];
}

export function valueAt(band: Band, time: number): number {
  if (band.values.length === 0) return 0;
  const [a, b, t] = between(band.times, time);
  return band.values[a]! + (band.values[b]! - band.values[a]!) * t;
}

export function colorAt(band: Band, time: number): Rgb {
  if (band.values.length === 0) return [0, 0, 0];
  const [a, b, t] = between(band.times, time);
  const rgb = (value: number): Rgb => [((value >>> 16) & 0xff) / 255, ((value >>> 8) & 0xff) / 255, (value & 0xff) / 255];
  const [from, to] = [rgb(band.values[a]!), rgb(band.values[b]!)];
  return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
}

function mixLight(a: OutdoorLight, b: OutdoorLight, t: number): OutdoorLight {
  const rgb = (x: Rgb, y: Rgb): Rgb => [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t];
  return {
    direct: rgb(a.direct, b.direct), ambient: rgb(a.ambient, b.ambient), fogColor: rgb(a.fogColor, b.fogColor),
    skyTop: rgb(a.skyTop, b.skyTop), skyMiddle: rgb(a.skyMiddle, b.skyMiddle), skyBand1: rgb(a.skyBand1, b.skyBand1),
    skyBand2: rgb(a.skyBand2, b.skyBand2), smog: rgb(a.smog, b.smog),
    fogStart: a.fogStart + (b.fogStart - a.fogStart) * t, fogEnd: a.fogEnd + (b.fogEnd - a.fogEnd) * t,
    riverNear: rgb(a.riverNear, b.riverNear), riverFar: rgb(a.riverFar, b.riverFar), oceanNear: rgb(a.oceanNear, b.oceanNear), oceanFar: rgb(a.oceanFar, b.oceanFar),
    riverAlpha: [a.riverAlpha[0] + (b.riverAlpha[0] - a.riverAlpha[0]) * t, a.riverAlpha[1] + (b.riverAlpha[1] - a.riverAlpha[1]) * t],
    oceanAlpha: [a.oceanAlpha[0] + (b.oceanAlpha[0] - a.oceanAlpha[0]) * t, a.oceanAlpha[1] + (b.oceanAlpha[1] - a.oceanAlpha[1]) * t],
  };
}

/**
 * The lighting sun's direction (the way its light travels, world axes) at a time of day: the client's
 * DayNight tables as Onixaz/benilla-wotlk ported them (crates/benilla-world/src/lighting/daynight.rs,
 * after wowdev Rendering/DayNight): bearing 225° all day, polar angle 127° at midnight and noon and
 * 110° at 06:00 and 18:00, linear between, so the light always comes from above and night is only
 * the colours.
 */
export function sunDirection(halfMinutes: number): [number, number, number] {
  const PHI: readonly [number, number][] = [[0, 2.2165682], [0.25, 1.9198623], [0.5, 2.2165682], [0.75, 1.9198623]];
  const theta = 3.926991;
  const progress = ((halfMinutes % HALF_MINUTES_PER_DAY) + HALF_MINUTES_PER_DAY) % HALF_MINUTES_PER_DAY / HALF_MINUTES_PER_DAY;
  let next = PHI.findIndex(([at]) => progress < at);
  if (next < 0) next = 0;
  const previous = (next - 1 + PHI.length) % PHI.length;
  const [from, a] = PHI[previous]!;
  const [to, b] = PHI[next]!;
  const span = (to - from + 1) % 1 || 1;
  const t = ((progress - from + 1) % 1) / span;
  const phi = a + (b - a) * t;
  return [Math.sin(phi) * Math.cos(theta), Math.sin(phi) * Math.sin(theta), Math.cos(phi)];
}

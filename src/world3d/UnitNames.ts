// Unit names above heads: the engine's own text in the world, not the interface's (no frames).
//
// Which units get a name, as Onixaz/benilla-wotlk traced it (crates/benilla-app/src/nameplates.rs,
// the gate at 0x729c70): the target always; the player's own character by UnitNameOwn; other
// players by UnitNameFriendlyPlayerName (those who can cooperate) or UnitNameEnemyPlayerName;
// critters and non-combat pets (creature types 8 and 12) by UnitNameNonCombatCreatureName; other
// creatures by UnitNameNPC. Units flagged not selectable (UNIT_FLAG_NOT_SELECTABLE 0x02000000)
// have none. A creature's subtitle is a second line in angle brackets.
// The text is Friz Quadrata in the unit's selection colour, standing over the top of the model.
// Its size is the client's (PlayerName.cpp, Wow.exe 0x7e5640, 0x7e5420): text in the 3D world, a
// line 0.2 yd tall (0x9e8d84) for a unit up to 4 yd high, h × 0.25 × 1.5 times that above (h the
// height of the model's name attachment over its feet, here the model's top), so it shrinks with
// distance as the world does; no fixed size on the screen. Not built yet: pets, totems and guardians,
// guild and title lines, AFK/DND tags, the combat flash.

export const UNIT_NAME_FONT = "Fonts\\FRIZQT__.TTF";

/** What decides a unit's name label. */
export interface NameSubject {
  name: string;
  /** A creature's subtitle (its query's title). */
  subtitle?: string | undefined;
  self: boolean;
  player: boolean;
  target: boolean;
  /** The unit and the player can cooperate (a friendly player). */
  cooperates: boolean;
  /** Creature type (CreatureType.dbc): 8 critter, 12 non-combat pet. */
  creatureType: number;
  unitFlags: number;
}

/** The lines above the unit's head, or none. `cvar` answers "1" for an option that is on. */
export function nameLines(subject: NameSubject, cvar: (name: string) => string | undefined): string[] | undefined {
  if (!subject.name) return undefined;
  if (subject.unitFlags & 0x02000000) return undefined;
  const on = (name: string) => cvar(name) === "1";
  const shown = subject.target
    || (subject.self ? on("UnitNameOwn")
      : subject.player ? on(subject.cooperates ? "UnitNameFriendlyPlayerName" : "UnitNameEnemyPlayerName")
        : subject.creatureType === 8 || subject.creatureType === 12 ? on("UnitNameNonCombatCreatureName")
          : on("UnitNameNPC"));
  if (!shown) return undefined;
  return !subject.player && subject.subtitle ? [subject.name, `<${subject.subtitle}>`] : [subject.name];
}

/** A line's height in yards for a unit whose model's top stands `height` yards above its feet (0x7e5420). */
export function nameScale(height: number): number {
  return height <= 4 ? 0.2 : height * 0.25 * 1.5 * 0.2;
}

/** A label for the interface renderer: text whose bottom centre is at (x, y), in interface units. */
export interface WorldLabel {
  key: string;
  text: string;
  x: number;
  y: number;
  height: number;
  color: { r: number; g: number; b: number };
  /** A raid target icon (0-7) instead of text: a cell of RAID_TARGET_ICONS, `height` square. */
  icon?: number;
  /** Faded (floating combat text), 1 when absent. */
  alpha?: number;
  /** A black shadow under the text at half its alpha (floating combat text, 0x7e6850). */
  shadow?: boolean;
}

/** The raid target icons, four by four (PlayerName.cpp loads it, 0x7e64d0). */
export const RAID_TARGET_ICONS = "Interface\\TargetingFrame\\UI-RaidTargetingIcons";

/** What the labels are built from each frame. */
export interface LabelHost {
  /** The units drawn last frame: feet and model top (world z). */
  placed(): Iterable<[{ guid: bigint }, { x: number; y: number; z: number; top: number }]>;
  project(point: readonly number[], screenWidth: number): { x: number; y: number } | undefined;
  /** The unit's name facts, or nothing for an object that is not a unit (yet). */
  subject(guid: bigint): NameSubject | undefined;
  color(guid: bigint): [number, number, number];
  cvar(name: string): string | undefined;
  /** The unit's raid target icon (0-7), if it has one. */
  icon?(guid: bigint): number | undefined;
}

/** The names above the drawn units' heads, as labels in interface units (`screenWidth` wide, 768 high). */
export function unitLabels(host: LabelHost, screenWidth: number): WorldLabel[] {
  const labels: WorldLabel[] = [];
  for (const [object, at] of host.placed()) {
    const subject = host.subject(object.guid);
    const lines = subject ? nameLines(subject, (name) => host.cvar(name)) ?? [] : [];
    const icon = host.icon?.(object.guid);
    if (lines.length === 0 && icon === undefined) continue;
    const line = nameScale(at.top - at.z);
    const base = host.project([at.x, at.y, at.top + 0.25], screenWidth);
    if (!base || base.x < -200 || base.x > screenWidth + 200 || base.y < -50 || base.y > 818) continue;
    // The raid target icon (0x7e5640): a 1 yd square facing the camera, standing on the name (its
    // lines and one more line) or on the head when there is none.
    if (icon !== undefined) {
      const bottom = at.top + 0.25 + (lines.length > 0 ? line * (lines.length + 1) : 0);
      const [low, high] = [host.project([at.x, at.y, bottom], screenWidth), host.project([at.x, at.y, bottom + 1], screenWidth)];
      if (low && high && Math.abs(high.y - low.y) >= 1) {
        labels.push({ key: `${object.guid.toString(16)}:icon`, text: "", x: low.x, y: low.y, height: Math.abs(high.y - low.y), color: { r: 1, g: 1, b: 1 }, icon });
      }
    }
    if (lines.length === 0) continue;
    // The line's height on the screen: the world's 0.2 yd (or more) seen from the camera.
    const above = host.project([at.x, at.y, at.top + 0.25 + line], screenWidth);
    if (!above) continue;
    const height = Math.abs(above.y - base.y);
    if (height < 0.5) continue;
    const [r, g, b] = host.color(object.guid);
    // The last line sits on the anchor, the ones before it above (name over subtitle).
    lines.forEach((text, index) => labels.push({
      key: `${object.guid.toString(16)}:${index}`, text, x: base.x, y: base.y + (lines.length - 1 - index) * height, height, color: { r, g, b },
    }));
  }
  return labels;
}

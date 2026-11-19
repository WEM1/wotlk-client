// Unit names above heads: the engine's own text in the world, not the interface's (no frames).
//
// Which units get a name, as Onixaz/benilla-wotlk traced it (crates/benilla-app/src/nameplates.rs,
// the gate at 0x729c70): the target always; the player's own character by UnitNameOwn; other
// players by UnitNameFriendlyPlayerName (those who can cooperate) or UnitNameEnemyPlayerName;
// critters and non-combat pets (creature types 8 and 12) by UnitNameNonCombatCreatureName; other
// creatures by UnitNameNPC. Units flagged not selectable (UNIT_FLAG_NOT_SELECTABLE 0x02000000)
// have none. A creature's subtitle is a second line in angle brackets.
// The text is Friz Quadrata in the unit's selection colour, standing over the top of the model.
// The reference makes a line 0.2 yd tall in the world for units up to 4 yd (0.075 × height above);
// that is 30 interface units at the default camera distance and 3 at 25 yd, far from what the client
// shows, so here a line keeps NAME_HEIGHT on the screen and only the reference's height law scales
// it (big creatures, bigger names). A stand-in until measured in the native client (size, gap above
// the model, whether it shrinks with distance). Not built yet: pets, totems and guardians, guild and
// title lines, AFK/DND tags, the combat flash.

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

/** A line's height in yards for a unit whose model's top stands `height` yards above its feet (the reference's law). */
export function nameScale(height: number): number {
  return height <= 4 ? 0.2 : (height / 4) * 1.5 * 0.2;
}

/** A name line's height on the screen in interface units, for units up to 4 yd (a stand-in, see above). */
export const NAME_HEIGHT = 12;

/** A label for the interface renderer: text whose bottom centre is at (x, y), in interface units. */
export interface WorldLabel {
  key: string;
  text: string;
  x: number;
  y: number;
  height: number;
  color: { r: number; g: number; b: number };
}

/** What the labels are built from each frame. */
export interface LabelHost {
  /** The units drawn last frame: feet and model top (world z). */
  placed(): Iterable<[{ guid: bigint }, { x: number; y: number; z: number; top: number }]>;
  project(point: readonly number[], screenWidth: number): { x: number; y: number } | undefined;
  /** The unit's name facts, or nothing for an object that is not a unit (yet). */
  subject(guid: bigint): NameSubject | undefined;
  color(guid: bigint): [number, number, number];
  cvar(name: string): string | undefined;
}

/** The names above the drawn units' heads, as labels in interface units (`screenWidth` wide, 768 high). */
export function unitLabels(host: LabelHost, screenWidth: number): WorldLabel[] {
  const labels: WorldLabel[] = [];
  for (const [object, at] of host.placed()) {
    const subject = host.subject(object.guid);
    const lines = subject ? nameLines(subject, (name) => host.cvar(name)) : undefined;
    if (!lines) continue;
    const height = NAME_HEIGHT * nameScale(at.top - at.z) / 0.2;
    const base = host.project([at.x, at.y, at.top + 0.25], screenWidth);
    if (!base || base.x < -200 || base.x > screenWidth + 200 || base.y < -50 || base.y > 818) continue;
    const [r, g, b] = host.color(object.guid);
    // The last line sits on the anchor, the ones before it above (name over subtitle).
    lines.forEach((text, index) => labels.push({
      key: `${object.guid.toString(16)}:${index}`, text, x: base.x, y: base.y + (lines.length - 1 - index) * height, height, color: { r, g, b },
    }));
  }
  return labels;
}

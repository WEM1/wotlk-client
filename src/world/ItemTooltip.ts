// An item's tooltip lines from its template (the server's item query) and, for an item the player
// has, its object (durability, soulbound). Every text is a client string (GlobalStrings: INVTYPE_*,
// ITEM_MOD_*, DAMAGE_TEMPLATE, …) put together with the client's own format; the colors are
// FrameXML's font colors.
//
// The order is the native client's as far as it is known here: name, binding, uniqueness, slot and
// type, damage and speed, damage per second, armor, block, base stats, resistances, durability,
// classes, required level, equip bonuses, item spells ("Benutzen:", "Anlegen:", "Trefferchance:"
// with the spell's description, src/world/SpellText.ts), charges, description. Sockets, set bonuses,
// enchantments, cooldowns and sell prices are not shown yet; whether the native client shows
// "Requires Level 1" is not checked (here only levels above 1 are shown).

import { ITEM_BONDING as BIND, ITEM_FIELD_FLAGS, ITEM_MOD_TYPES, ITEM_SPELL_TRIGGERS as TRIGGER } from "../generated/protocol.ts";
import type { ItemTemplate } from "./ItemCache.ts";
import type { TooltipLine } from "../ui/tooltipMethods.ts";

type Color = { r: number; g: number; b: number };

const STAT_NAMES: ReadonlyMap<number, string> = new Map(Object.entries(ITEM_MOD_TYPES).map(([name, id]) => [id, name]));
/** Mana, health, agility, strength, intellect, spirit, stamina: "+N Stat" lines; the rest are equip bonuses. */
const BASE_STATS: ReadonlySet<number> = new Set([0, 1, 3, 4, 5, 6, 7]);
const ITEM_FLAG = { heroic: 0x8, conjured: 0x2 } as const;
const ITEM_CLASS = { weapon: 2, armor: 4 } as const;
/** The line prefix of each spell trigger; learning a recipe (6) and soulstones (4) have no line of their own. */
const TRIGGER_TEXT: ReadonlyMap<number, string> = new Map([
  [TRIGGER.ITEM_SPELLTRIGGER_ON_USE, "ITEM_SPELL_TRIGGER_ONUSE"],
  [TRIGGER.ITEM_SPELLTRIGGER_ON_NO_DELAY_USE, "ITEM_SPELL_TRIGGER_ONUSE"],
  [TRIGGER.ITEM_SPELLTRIGGER_ON_EQUIP, "ITEM_SPELL_TRIGGER_ONEQUIP"],
  [TRIGGER.ITEM_SPELLTRIGGER_CHANCE_ON_HIT, "ITEM_SPELL_TRIGGER_ONPROC"],
]);

export interface ItemTooltipHost {
  /** A client string by name. */
  text(name: string): string | undefined;
  /** The client's string.format (positional arguments, %c). */
  format(pattern: string, ...args: (string | number)[]): string;
  /** A FrameXML color table by name (NORMAL_FONT_COLOR, RED_FONT_COLOR, …). */
  color(name: string): Color | undefined;
  /** The INVTYPE_* token of an inventory type (Wow.exe's table). */
  inventoryToken(type: number): string | undefined;
  subclassName(itemClass: number, subclass: number): string | undefined;
  /** The quality's color (ITEM_QUALITY_COLORS). */
  qualityColor(quality: number): Color;
  /** Playable classes: id and localized name. */
  classes(): { id: number; name: string }[];
  /** A spell's description with its values filled in, once its record is there. */
  spellText(id: number): string | undefined;
  readonly player: { level: number; classId: number };
}

/** The item object's fields the tooltip reads, for an item the player has. */
export interface ItemInstance { durability: number; maxDurability: number; flags: number }

export function itemTooltip(template: ItemTemplate, instance: ItemInstance | undefined, host: ItemTooltipHost): TooltipLine[] {
  const white = host.color("HIGHLIGHT_FONT_COLOR") ?? { r: 1, g: 1, b: 1 };
  const red = host.color("RED_FONT_COLOR") ?? white;
  const green = host.color("GREEN_FONT_COLOR") ?? white;
  const gold = host.color("NORMAL_FONT_COLOR") ?? white;
  const lines: TooltipLine[] = [];
  const add = (left: string | undefined, color: Color = white, right?: string, rightColor: Color = white) => {
    if (left === undefined) return;
    lines.push(right === undefined ? { left, color } : { left, color, right, rightColor });
  };
  /** A line the native client word wraps (Ruhestein's "Benutzen: Bringt Euch zurück nach: …"). */
  const addWrapped = (left: string, color: Color) => lines.push({ left, color, wrap: true });
  const text = (name: string) => host.text(name);
  const formatted = (name: string, ...args: (string | number)[]) => {
    const pattern = text(name);
    return pattern === undefined ? undefined : host.format(pattern, ...args);
  };

  add(template.name, host.qualityColor(template.quality));
  if (template.flags & ITEM_FLAG.heroic) add(text("ITEM_HEROIC"), green);
  if (template.flags & ITEM_FLAG.conjured) add(text("ITEM_CONJURED"));
  if (instance && instance.flags & ITEM_FIELD_FLAGS.ITEM_FIELD_FLAG_SOULBOUND) add(text("ITEM_SOULBOUND"));
  else if (template.bonding === BIND.BIND_WHEN_PICKED_UP) add(text("ITEM_BIND_ON_PICKUP"));
  else if (template.bonding === BIND.BIND_WHEN_EQUIPPED) add(text("ITEM_BIND_ON_EQUIP"));
  else if (template.bonding === BIND.BIND_WHEN_USE) add(text("ITEM_BIND_ON_USE"));
  else if (template.bonding === BIND.BIND_QUEST_ITEM || template.bonding === BIND.BIND_QUEST_ITEM1) add(text("ITEM_BIND_QUEST"));
  if (template.maxCount === 1) add(text("ITEM_UNIQUE"));
  else if (template.maxCount > 1) add(formatted("ITEM_UNIQUE_MULTIPLE", template.maxCount));
  if (template.startQuest) add(text("ITEM_STARTS_QUEST"));

  // Slot and type: "Zweihändig      Schwert".
  const token = template.inventoryType > 0 ? host.inventoryToken(template.inventoryType) : undefined;
  const slot = token ? text(token) : undefined;
  const kind = (template.itemClass === ITEM_CLASS.weapon || (template.itemClass === ITEM_CLASS.armor && template.subclass > 0))
    ? host.subclassName(template.itemClass, template.subclass) : undefined;
  if (slot) add(slot, white, kind || undefined);
  else if (kind) add(kind);

  // Damage, speed and damage per second.
  const [first, ...more] = template.damages;
  if (first) {
    const speed = template.delay / 1000;
    const school = (damage: { school: number }) => text(`DAMAGE_SCHOOL${damage.school + 1}`) ?? "";
    const range = (damage: { min: number; max: number; school: number }, plain: string, withSchool: string) =>
      damage.school > 0 ? formatted(withSchool, damage.min, damage.max, school(damage)) : formatted(plain, damage.min, damage.max);
    const speedText = speed > 0 ? `${text("SPEED") ?? ""} ${host.format("%.2f", speed)}` : undefined;
    add(range(first, "DAMAGE_TEMPLATE", "DAMAGE_TEMPLATE_WITH_SCHOOL"), white, speedText);
    for (const damage of more) add(range(damage, "PLUS_DAMAGE_TEMPLATE", "PLUS_DAMAGE_TEMPLATE_WITH_SCHOOL"));
    if (speed > 0) {
      const average = template.damages.reduce((sum, damage) => sum + (damage.min + damage.max) / 2, 0);
      add(formatted("DPS_TEMPLATE", average / speed));
    }
  }
  if (template.armor > 0) add(formatted("ARMOR_TEMPLATE", template.armor));
  if (template.block > 0) add(formatted("SHIELD_BLOCK_TEMPLATE", template.block));

  // The sign fills the strings' %c (ITEM_MOD_AGILITY "%c%d Agility"): a character code, as the client
  // hands '+' or '-' to its own format; Lua's %c refuses the text "+".
  const sign = (value: number) => (value < 0 ? 45 : 43);
  for (const stat of template.stats) {
    const name = STAT_NAMES.get(stat.type);
    if (!name || stat.value === 0 || !BASE_STATS.has(stat.type)) continue;
    add(formatted(name, sign(stat.value), Math.abs(stat.value)));
  }
  template.resistances.forEach((value, index) => {
    if (value !== 0) add(formatted("ITEM_RESIST_SINGLE", sign(value), Math.abs(value), text(`DAMAGE_SCHOOL${index + 2}`) ?? ""));
  });

  if (template.maxDurability > 0) {
    const current = instance?.durability ?? template.maxDurability;
    add(formatted("DURABILITY_TEMPLATE", current, instance?.maxDurability || template.maxDurability), current === 0 ? red : white);
  }

  // Classes, only when some playable class may not use it; red when the player's class may not.
  const classes = host.classes();
  const allowed = classes.filter((each) => template.allowableClass & (1 << (each.id - 1)));
  if (template.allowableClass > 0 && allowed.length < classes.length) {
    const mine = allowed.some((each) => each.id === host.player.classId);
    add(formatted("ITEM_CLASSES_ALLOWED", allowed.map((each) => each.name).join(", ")), mine ? white : red);
  }
  if (template.requiredLevel > 1) add(formatted("ITEM_MIN_LEVEL", template.requiredLevel), host.player.level >= template.requiredLevel ? white : red);

  // Equip bonuses: "Anlegen: Erhöht Eure Trefferwertung um 10."
  const onEquip = text("ITEM_SPELL_TRIGGER_ONEQUIP") ?? "";
  for (const stat of template.stats) {
    const name = STAT_NAMES.get(stat.type);
    if (!name || stat.value === 0 || BASE_STATS.has(stat.type)) continue;
    const bonus = formatted(name, stat.value);
    if (bonus) add(`${onEquip} ${bonus}`, green);
  }
  for (const spell of template.spells) {
    const prefix = TRIGGER_TEXT.get(spell.trigger);
    const description = prefix ? host.spellText(spell.id) : undefined;
    if (prefix && description) addWrapped(`${text(prefix) ?? ""} ${description}`, green);
  }
  // Charges, for items that have more than one use (a potion's single, consumed charge is not shown).
  const charges = Math.max(0, ...template.spells.map((spell) => Math.abs(spell.charges)));
  if (charges > 1) add(formatted("ITEM_SPELL_CHARGES", charges));
  if (template.description) addWrapped(`"${template.description}"`, gold);
  return lines;
}

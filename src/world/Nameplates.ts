// Nameplates (the V keys): the client's plate frames over units' heads, health bar, name and level.
//
// After the client as Onixaz/benilla-wotlk traced it (benilla-app vplates.rs, benilla-ui
// script/nameplate.rs):
// - Each plate is an anonymous Button on WorldFrame (frame level 1), its regions in the client's
//   creation order, the order plate add-ons read them in: the border (Nameplate-Border), the glow
//   (Nameplate-Glow, ADD, HIGHLIGHT layer, shown on mouseover), the name, the level, the skull
//   (UI-TargetingFrame-Skull), the raid icon; the cast bar's border, shield and icon; then two
//   StatusBar children, the health bar (UI-TargetingFrame-BarFill) and the cast bar. A plate stays
//   bound to its unit while it has one; plates are pooled, never destroyed.
// - Shown (0x72b060) for a unit within 41 yards whose kind the CVars nameplateShowEnemies /
//   nameplateShowFriends allow (friendly: a player that cooperates, anything else that cannot be
//   attacked); never for critters (creature type 8), non-combat pets (12), the dead, nor a player
//   neither friendly nor attackable; only when its head is on the screen.
// - Placed with its top centre on the unit's head plus 2/3 yard, projected. Sizes in fractions of
//   the screen's diagonal in pixels, outside the UI scale: plate 0.1 × 0.025, the health bar 0.0804 ×
//   0.007025 from its bottom left + (0.0031, 0.003125), the name 0.01 high with its bottom on the
//   plate's centre, the level 0.009 high centred at the bottom right − (0.0092, −0.0071), the skull
//   0.01 there too; text at most 32 px.
// - The bar's colour: hostile red, a player blue, friendly green, else yellow; the level in the con
//   colour (+5 red, +3 orange, −2 yellow, then green until grey); the skull for a boss, or a hostile
//   10 levels up. With a target, every other plate at alpha 0x7F / 255.
//
// - The target's plate shows its cast (showVKeyCastbar; benilla-app vplates/cast_bar.rs, after
//   0x720e50 and 0x98e9f0): a bar of the plate's bar size from the cast border's bottom right −
//   (0.003125, −0.003125), the border (the plate border mirrored) half a plate below the plate, the
//   spell's icon (0.01) centred at the border's bottom left + the level's offset. It fills in
//   (1, 0.7, 0); running out it turns green, a cast already at its end red, and then fades over a
//   second (linear, as benilla; the reference's decay depends on the frame rate). Trade skills
//   (Attributes 0x20) show none.
//
// A channel drains from its end instead.
//
// Not built: the shield of casts that cannot be interrupted, raid icons,
// class colours, pets', guardians' and totems' own toggles, overlap seating (nameplateAllowOverlap
// 0), the threat text.

import type { UiRuntime } from "../ui/UiRuntime.ts";
import { Frame } from "../ui/objects.ts";

/** One unit a plate may show for, as the world knows it this frame. */
export interface PlateUnit {
  guid: bigint;
  name: string;
  level: number | undefined;
  health: number;
  maxHealth: number;
  /** UnitReaction towards the player (1 hated … 8 exalted). */
  reaction: number;
  isPlayer: boolean;
  cooperates: boolean;
  attackable: boolean;
  creatureType: number;
  dead: boolean;
  /** A boss (type flag 4, Units.isBossCreature): the skull (Wow.exe 0x98ef51). */
  boss: boolean;
  /** The cast it is making (the target's only): spell, start and end (performance.now() ms), icon, whether a trade skill. */
  cast?: { spellId: number; start: number; end: number; icon: string | undefined; tradeSkill: boolean; channel: boolean } | undefined;
  /** Where its head is in the interface (x, y from the bottom left, UI units), or undefined off screen. */
  screen: { x: number; y: number } | undefined;
  distance: number;
}

const PLATE = { width: 0.1, height: 0.025, barX: 0.0031, barY: 0.003125, barWidth: 0.0804, barHeight: 0.007025, name: 0.01, level: 0.009, levelX: 0.0092, levelY: 0.0071, skull: 0.01, raid: 0.02, castOff: 0.003125, castIcon: 0.01 };
const CAST_COLOUR = { casting: [1, 0.7, 0], failed: [1, 0, 0], finished: [0, 1, 0] } as const;

/** One plate's cast bar, as the client's plate keeps it (pushed on a change, stepped every frame). */
export class CastBar {
  shown = false;
  max = 0;
  value = 0;
  casting = false;
  channeling = false;
  fade = 0;
  colour: readonly number[] = CAST_COLOUR.casting;
  icon: string | undefined;
  #source = "";

  feed(cast: PlateUnit["cast"], now: number): void {
    const key = cast ? `${cast.spellId}:${cast.start}:${cast.end}` : "";
    if (key === this.#source) return;
    this.#source = key;
    if (!cast) { this.#set(0, 0, undefined); return; }
    // A cast fills from its start, a channel drains to its end.
    this.#set((cast.end - cast.start) / 1000, (cast.channel ? cast.end - now : now - cast.start) / 1000, cast);
  }

  #set(max: number, value: number, cast: PlateUnit["cast"]): void {
    if (max < value) return;
    this.max = max;
    this.value = Math.min(Math.max(value, 0), max);
    this.channeling = cast?.channel ?? false;
    if (!cast || cast.tradeSkill) { this.#hide(); return; }
    if (this.channeling ? this.value !== 0 : max !== this.value) { this.colour = CAST_COLOUR.casting; this.casting = true; this.fade = 0; }
    else { this.colour = CAST_COLOUR.failed; this.casting = false; this.fade = 1; }
    this.shown = true;
    if (cast.icon) this.icon = cast.icon;
  }

  #hide(): void {
    this.shown = false;
    this.casting = false;
    this.fade = 0;
  }

  tick(dt: number, enabled: boolean): void {
    if (!enabled) { this.#hide(); return; }
    if (this.fade > 0) {
      this.fade -= dt;
      if (this.fade <= 0) this.#hide();
      return;
    }
    if (!this.casting) { this.#hide(); return; }
    const value = this.channeling ? this.value - dt : this.value + dt;
    if (this.channeling ? value < 0 : value > this.max) { this.fade = 1; this.colour = CAST_COLOUR.finished; this.casting = false; }
    this.value = Math.min(Math.max(value, 0), this.max);
  }

  get alpha(): number {
    return this.fade > 0 ? Math.min(1, this.fade) : 1;
  }
}
const MAX_DISTANCE = 41;
const DIM_ALPHA = 0x7f / 255;

const LUA = String.raw`
local function new()
  local f = CreateFrame("Button", nil, WorldFrame)
  f:SetFrameLevel(1)
  f:RegisterForClicks("LeftButtonUp", "RightButtonUp")
  local border = f:CreateTexture(nil, "ARTWORK"); border:SetTexture("Interface\\Tooltips\\Nameplate-Border")
  border:SetAllPoints(f)
  local glow = f:CreateTexture(nil, "HIGHLIGHT"); glow:SetTexture("Interface\\Tooltips\\Nameplate-Glow"); glow:SetBlendMode("ADD")
  glow:SetAllPoints(f); glow:Hide()
  local name = f:CreateFontString(nil, "ARTWORK"); name:SetShadowColor(0, 0, 0, 1)
  local level = f:CreateFontString(nil, "ARTWORK"); level:SetShadowColor(0, 0, 0, 1)
  local skull = f:CreateTexture(nil, "OVERLAY"); skull:SetTexture("Interface\\TargetingFrame\\UI-TargetingFrame-Skull"); skull:Hide()
  local raid = f:CreateTexture(nil, "ARTWORK"); raid:SetTexture("Interface\\TargetingFrame\\UI-RaidTargetingIcons"); raid:Hide()
  local castBorder = f:CreateTexture(nil, "ARTWORK"); castBorder:SetTexture("Interface\\Tooltips\\Nameplate-Border"); castBorder:SetTexCoord(1, 0, 0, 1); castBorder:Hide()
  local castShield = f:CreateTexture(nil, "ARTWORK"); castShield:SetTexture("Interface\\Tooltips\\Nameplate-CastBar-Shield"); castShield:Hide()
  local castIcon = f:CreateTexture(nil, "OVERLAY"); castIcon:Hide()
  local bar = CreateFrame("StatusBar", nil, f); bar:SetStatusBarTexture("Interface\\TargetingFrame\\UI-TargetingFrame-BarFill"); bar:SetFrameLevel(0)
  local cast = CreateFrame("StatusBar", nil, f); cast:SetFrameLevel(0); cast:Hide()
  cast:SetStatusBarTexture("Interface\TargetingFrame\UI-TargetingFrame-BarFill")
  f.__name, f.__level, f.__skull, f.__bar, f.__glow = name, level, skull, bar, glow
  f.__castBorder, f.__castShield, f.__castIcon, f.__cast = castBorder, castShield, castIcon, cast
  f:SetScript("OnEnter", function(self) __WOTLK_PlateHover(self, true) end)
  f:SetScript("OnLeave", function(self) __WOTLK_PlateHover(self, false) end)
  f:SetScript("OnClick", function(self, button) __WOTLK_PlateClick(self, button) end)
  f:Hide()
  return f
end
__WOTLK_PLATE_NEW = new
function __WOTLK_PlateLayout(f, w, h, bx, by, bw, bh, nameH, levelH, lx, ly, skull, shadow, castOff, castIcon)
  f.__castBorder:ClearAllPoints(); f.__castBorder:SetPoint("CENTER", f, "CENTER", 0, -h / 2); f.__castBorder:SetWidth(w); f.__castBorder:SetHeight(h)
  f.__castShield:ClearAllPoints(); f.__castShield:SetPoint("CENTER", f.__castBorder, "CENTER", 0, -h / 2); f.__castShield:SetWidth(w); f.__castShield:SetHeight(h)
  f.__cast:ClearAllPoints(); f.__cast:SetPoint("BOTTOMRIGHT", f.__castBorder, "BOTTOMRIGHT", -castOff, castOff); f.__cast:SetWidth(bw); f.__cast:SetHeight(bh)
  f.__castIcon:ClearAllPoints(); f.__castIcon:SetPoint("CENTER", f.__castBorder, "BOTTOMLEFT", lx, ly); f.__castIcon:SetWidth(castIcon); f.__castIcon:SetHeight(castIcon)
  f:SetWidth(w); f:SetHeight(h)
  f.__bar:ClearAllPoints(); f.__bar:SetPoint("BOTTOMLEFT", f, "BOTTOMLEFT", bx, by); f.__bar:SetWidth(bw); f.__bar:SetHeight(bh)
  f.__name:ClearAllPoints(); f.__name:SetPoint("BOTTOM", f, "CENTER", 0, 0); f.__name:SetFont("Fonts\\FRIZQT__.TTF", nameH)
  f.__level:ClearAllPoints(); f.__level:SetPoint("CENTER", f, "BOTTOMRIGHT", -lx, ly); f.__level:SetFont("Fonts\\FRIZQT__.TTF", levelH)
  f.__name:SetShadowOffset(shadow, -shadow); f.__level:SetShadowOffset(shadow, -shadow)
  f.__skull:ClearAllPoints(); f.__skull:SetPoint("CENTER", f, "BOTTOMRIGHT", -lx, ly); f.__skull:SetWidth(skull); f.__skull:SetHeight(skull)
end
function __WOTLK_PlateDrive(f, x, y, health, maxHealth, r, g, b, name, level, lr, lg, lb, skull, alpha, hovered)
  f:ClearAllPoints(); f:SetPoint("TOP", WorldFrame, "BOTTOMLEFT", x, y)
  f.__bar:SetMinMaxValues(0, maxHealth); f.__bar:SetValue(health); f.__bar:SetStatusBarColor(r, g, b)
  f.__name:SetText(name)
  if hovered then f.__name:SetTextColor(1, 1, 0) else f.__name:SetTextColor(1, 1, 1) end
  if hovered then f.__glow:Show() else f.__glow:Hide() end
  if skull then f.__skull:Show(); f.__level:Hide() else f.__skull:Hide(); f.__level:SetText(level); f.__level:SetTextColor(lr, lg, lb); f.__level:Show() end
  f:SetAlpha(alpha)
  if not f:IsShown() then f:Show() end
end
function __WOTLK_PlateCast(f, shown, max, value, r, g, b, a, icon)
  if not shown then
    f.__cast:Hide(); f.__castBorder:Hide(); f.__castIcon:Hide()
    return
  end
  f.__cast:SetMinMaxValues(0, max); f.__cast:SetValue(value); f.__cast:SetStatusBarColor(r, g, b, a)
  f.__castBorder:SetVertexColor(1, 1, 1, a); f.__castIcon:SetVertexColor(1, 1, 1, a)
  if icon then f.__castIcon:SetTexture(icon) end
  f.__cast:Show(); f.__castBorder:Show(); f.__castIcon:Show()
end
`;

export interface NameplateHost {
  readonly runtime: UiRuntime;
  cvar(name: string): string | undefined;
  /** The player's level (for the con colour and the skull). */
  playerLevel(): number;
  /** The highest level that is grey to the player. */
  greyLevel(playerLevel: number): number;
  target(): bigint | undefined;
  /** The mouse moved onto a plate (its unit is the mouseover) or off it. */
  hover(guid: bigint | undefined): void;
  /** A plate was clicked: the left button selects, the right selects and interacts. */
  click(guid: bigint, button: string): void;
  /** SetUIVisibility's flag: off, no plate shows (0x72b0a0). */
  uiVisible?(): boolean;
}

interface Plate { frame: Frame; guid: bigint | undefined; last: string; layout: string; cast: CastBar; castLast: string }

export class Nameplates {
  readonly #host: NameplateHost;
  readonly #plates: Plate[] = [];
  #hovered: bigint | undefined;
  #lastFrame = performance.now();
  /** The units that have a plate this frame (their overhead name is not drawn). */
  readonly shown = new Set<bigint>();

  constructor(host: NameplateHost) {
    this.#host = host;
    const vm = host.runtime.lua;
    vm.run(LUA, "=nameplates");
    const plateOf = (frame: unknown) => this.#plates.find((plate) => plate.frame === frame);
    host.runtime.setGlobalFunction("__WOTLK_PlateHover", (lua) => {
      const plate = plateOf(host.runtime.objectAt(1));
      const entering = lua.toBoolean(2);
      if (!plate?.guid) return 0;
      if (entering) this.#hovered = plate.guid;
      else if (this.#hovered === plate.guid) this.#hovered = undefined;
      host.hover(this.#hovered);
      return 0;
    });
    host.runtime.setGlobalFunction("__WOTLK_PlateClick", (lua) => {
      const plate = plateOf(host.runtime.objectAt(1));
      if (plate?.guid !== undefined) host.click(plate.guid, lua.toString(2) ?? "LeftButton");
      return 0;
    });
  }

  #newPlate(): Plate {
    const vm = this.#host.runtime.lua;
    vm.getGlobal("__WOTLK_PLATE_NEW");
    vm.pcall(0, 1);
    const frame = this.#host.runtime.objectAt(-1);
    vm.pop(1);
    if (!(frame instanceof Frame)) throw new Error("the nameplate frame was not made");
    const plate = { frame, guid: undefined, last: "", layout: "", cast: new CastBar(), castLast: "" };
    this.#plates.push(plate);
    return plate;
  }

  #call(fn: string, args: (string | number | boolean | Frame | undefined)[]): void {
    const { runtime } = this.#host;
    const vm = runtime.lua;
    vm.getGlobal(fn);
    for (const arg of args) {
      if (arg instanceof Frame) runtime.pushObject(arg);
      else vm.push(arg);
    }
    vm.pcall(args.length, 0);
  }

  /** One frame: the plates for these units; `pixels` the screen in pixels, `unitsPerPixel` UI units per pixel. */
  update(units: PlateUnit[], pixels: { width: number; height: number }, unitsPerPixel: number): void {
    const host = this.#host;
    const on = (name: string) => (host.cvar(name) ?? "0") !== "0";
    const visible = host.uiVisible?.() ?? true;
    const enemies = visible && on("nameplateShowEnemies"), friends = visible && on("nameplateShowFriends");
    const diagonal = Math.hypot(pixels.width, pixels.height);
    const gx = (fraction: number) => Math.round(fraction * diagonal) * unitsPerPixel;
    const text = (fraction: number) => Math.min(32, Math.round(fraction * diagonal)) * unitsPerPixel;
    const layout = [gx(PLATE.width), gx(PLATE.height), gx(PLATE.barX), gx(PLATE.barY), gx(PLATE.barWidth), gx(PLATE.barHeight), text(PLATE.name), text(PLATE.level), gx(PLATE.levelX), gx(PLATE.levelY), gx(PLATE.skull), unitsPerPixel, gx(PLATE.castOff), gx(PLATE.castIcon)];
    const now = performance.now();
    const dt = Math.min(0.25, (now - this.#lastFrame) / 1000);
    this.#lastFrame = now;
    const castBars = on("showVKeyCastbar");
    const layoutKey = layout.join(",");
    const target = host.target();
    const mine = host.playerLevel();
    const grey = host.greyLevel(mine);
    const wanted = (enemies || friends) ? units.filter((unit) => {
      const friendly = unit.isPlayer ? unit.cooperates : !unit.attackable;
      if (!(friendly ? friends : enemies)) return false;
      if (unit.creatureType === 8 || unit.creatureType === 12 || unit.dead) return false;
      if (unit.isPlayer && !friendly && !unit.attackable) return false;
      return unit.distance <= MAX_DISTANCE && unit.screen !== undefined;
    }) : [];
    const keep = new Set(wanted.map((unit) => unit.guid));
    // Free the plates of units that have none now.
    for (const plate of this.#plates) {
      if (plate.guid !== undefined && !keep.has(plate.guid)) {
        plate.guid = undefined;
        plate.last = "";
        plate.cast = new CastBar();
        plate.castLast = "";
        this.#call("__WOTLK_PlateCast", [plate.frame, false]);
        host.runtime.setShown(plate.frame, false);
      }
    }
    this.shown.clear();
    for (const unit of wanted) {
      const plate = this.#plates.find((each) => each.guid === unit.guid) ?? this.#plates.find((each) => each.guid === undefined) ?? this.#newPlate();
      plate.guid = unit.guid;
      this.shown.add(unit.guid);
      if (plate.layout !== layoutKey) {
        this.#call("__WOTLK_PlateLayout", [plate.frame, ...layout]);
        plate.layout = layoutKey;
      }
      const colour = unit.reaction <= 2 ? [1, 0, 0] : unit.isPlayer ? [0, 0, 1] : unit.reaction >= 5 ? [0, 1, 0] : [1, 1, 0];
      const level = unit.level;
      const diff = (level ?? mine) - mine;
      const con = diff >= 5 ? [1, 25 / 255, 25 / 255] : diff >= 3 ? [1, 127 / 255, 63 / 255] : diff >= -2 ? [1, 1, 0] : (level ?? 0) > grey ? [63 / 255, 178 / 255, 63 / 255] : [127 / 255, 127 / 255, 127 / 255];
      const skull = level !== undefined && (unit.boss || (unit.reaction <= 2 && level >= mine + 10 && level > grey));
      const alpha = target === undefined || target === unit.guid ? 1 : DIM_ALPHA;
      // The cast bar: only the target's plate is fed a cast, every plate steps its own.
      plate.cast.feed(target === unit.guid ? unit.cast : undefined, now);
      plate.cast.tick(dt, castBars);
      const bar = plate.cast;
      const castArgs: (string | number | boolean | Frame | undefined)[] = bar.shown
        ? [plate.frame, true, bar.max, bar.value, ...bar.colour, bar.alpha, bar.icon]
        : [plate.frame, false];
      const castKey = castArgs.slice(1).join(",");
      if (castKey !== plate.castLast) {
        plate.castLast = castKey;
        this.#call("__WOTLK_PlateCast", castArgs);
      }
      const args: (string | number | boolean | Frame | undefined)[] = [plate.frame, unit.screen!.x, unit.screen!.y, unit.health, unit.maxHealth, ...colour, unit.name, level === undefined ? "" : String(level), ...con, skull, alpha, this.#hovered === unit.guid];
      const key = args.slice(1).join(",");
      if (key === plate.last) continue;
      plate.last = key;
      this.#call("__WOTLK_PlateDrive", args);
    }
  }
}

// GameTooltip (3.3.5a): an owner and an anchor, lines of left and right text, and a size that follows
// the text. The lines are the template's `$parentTextLeftN` / `$parentTextRightN` font strings; the
// engine adds more of the same kind when a tooltip needs them.
//
// Item, spell, unit and other content setters (SetInventoryItem, SetSpell, SetUnit, …) fill the lines
// from game data through a provider the world registers (setTooltipContent); setters without one
// leave the tooltip empty. A filled tooltip shows itself, as the engine's setters do, and then tells
// its scripts: OnTooltipSetItem, OnTooltipSetSpell or OnTooltipSetUnit (FrameXML recolours a
// mouseover unit's name there, GameTooltip.xml). Replaced or cleared content fires OnTooltipCleared.

import { clientBoolean } from "./methods.ts";
import { LuaType, type Lua } from "../lua/Lua.ts";
import { FontString, Frame, type FramePoint } from "./objects.ts";
import type { CreateHooks, LayoutProvider } from "./methods.ts";
import type { UiRuntime } from "./UiRuntime.ts";

// The sizer's constants are the engine's, not the template's. Measured in the native 3.3.5a client
// and the same as the 1.12 client's, which samwhosung/benilla traced from its WoW.exe
// (crates/benilla-ui/src/widget/kinds/mod.rs): pad 0x808e74, column gap 0x808e70, wrap 0x808e80.

/** The template's inset of its first line: TextLeft1 at TOPLEFT (10, -10); lines are 2 apart. */
const INSET = 10;
const LINE_GAP = 2;
/** The size added on each side of the text (measured: a 149.33 × 13.87 line, a 169.81 × 34.35 tooltip). */
const PAD = 10.24;
/** Space between a line's left and right text (measured: "aaa" 22.40 + "bbb" 23.47, 104.75 wide). */
const COLUMN_GAP = 38.4;
/**
 * Where wrapped lines (AddLine's and SetText's `wrap`) break: at the widest unwrapped line, but no
 * narrower than this. The engine sets it (0x808e80 in 1.12); GameTooltipTemplate.xml and FrameXML don't. Measured in
 * the native 3.3.5a client with test lines (GetStringWidth, GetHeight; UI scales 0.7, 0.9 and 1,
 * windows 720 and 1009 pixels high): the longest line kept whole was 230.40–230.72 wide, the
 * shortest one broken 231.11–231.62, in the tooltip's own units at every scale and window size.
 * 230.4 (0.3 × 768) plus Text's half-unit tolerance breaks inside that range. After breaking, the
 * tooltip is only as wide as its widest line (Ruhestein: 212.3, Geselligkeit: 228.3).
 */
const WRAP_WIDTH = 230.4;

/** SetOwner anchor types: the tooltip's point, the owner's point (ANCHOR_CURSOR/NONE/PRESERVE apart). */
const OWNER_ANCHORS: Readonly<Record<string, [FramePoint, FramePoint]>> = {
  ANCHOR_TOPRIGHT: ["BOTTOMRIGHT", "TOPRIGHT"],
  ANCHOR_RIGHT: ["BOTTOMLEFT", "TOPRIGHT"],
  ANCHOR_BOTTOMRIGHT: ["TOPLEFT", "BOTTOMRIGHT"],
  ANCHOR_TOPLEFT: ["BOTTOMLEFT", "TOPLEFT"],
  ANCHOR_LEFT: ["BOTTOMRIGHT", "TOPLEFT"],
  ANCHOR_BOTTOMLEFT: ["TOPRIGHT", "BOTTOMLEFT"],
  ANCHOR_BOTTOM: ["TOP", "BOTTOM"],
  ANCHOR_TOP: ["BOTTOM", "TOP"],
};

/** Content setters without data in Milestone 1: the tooltip stays empty. */
const CONTENT_SETTERS = [
  "SetAction", "SetBagItem", "SetBuybackItem", "SetCurrencyToken", "SetEquipmentSet", "SetExistingSocketGem",
  "SetGlyph", "SetGuildBankItem", "SetHyperlink", "SetHyperlinkCompareItem", "SetInboxItem", "SetInventoryItem",
  "SetLFGCompletionReward", "SetLFGDungeonReward", "SetLootItem", "SetLootRollItem", "SetMerchantCostItem",
  "SetMerchantItem", "SetPetAction", "SetPossession", "SetQuestItem", "SetQuestLogItem", "SetQuestLogRewardSpell",
  "SetQuestLogSpecialItem", "SetQuestRewardSpell", "SetSendMailItem", "SetShapeshift", "SetSocketGem", "SetSpell",
  "SetSpellByID", "SetTalent", "SetTotem", "SetTracking", "SetTradePlayerItem", "SetTradeSkillItem",
  "SetTradeTargetItem", "SetTrainerService", "SetUnit", "SetUnitAura", "SetUnitBuff", "SetUnitDebuff", "SetAuctionItem",
  "SetAuctionSellItem", "SetBackpackToken", "SetInventoryItemByID", "SetItemByID",
];

/** One line of tooltip content: left text and color, optional right text and color. */
export interface TooltipLine {
  left: string;
  color?: { r: number; g: number; b: number };
  right?: string;
  rightColor?: { r: number; g: number; b: number };
  /** Word wrap the left text, as `AddLine(text, r, g, b, 1)` does (a line with right text is never wrapped). */
  wrap?: boolean;
}

/** What a content setter shows, and what it answers the caller (SetInventoryItem: hasItem, hasCooldown, repairCost). */
export interface TooltipContent {
  lines: TooltipLine[];
  returns?: (string | number | boolean | undefined)[];
  /** GameTooltip:GetItem's answer while this content is shown. */
  item?: { name: string; link: string };
  /** The content is an equipped item (IsEquippedItem; the item comparison skips it). */
  equipped?: boolean;
  /** GetUnit's and IsUnit's answer: the unit's name and the token it was set by. */
  unit?: { name: string; token: string; guid: bigint };
  /** The spell shown (GetSpell): its name and rank. */
  spell?: { name: string; rank: string };
  /** The `$parentStatusBar` health bar under a unit's lines. */
  statusBar?: { min: number; max: number; value: number };
  /** A sell price (copper) the tooltip adds through its OnTooltipAddMoney script (a vendor is open). */
  money?: number;
}

/** A content setter's data source: the setter's arguments (from stack index 2) to content, or nothing. */
export type TooltipProvider = (vm: Lua) => TooltipContent | undefined;

const PROVIDERS = new WeakMap<UiRuntime, Map<string, TooltipProvider>>();
/** Which unit a token names now (IsUnit compares with it); the world registers it. */
const UNIT_GUIDS = new WeakMap<UiRuntime, (token: string) => bigint | undefined>();

/** SetOwner's anchor names (0x61eb40), in the client's order. */
const OWNER_ANCHOR_NAMES = ["ANCHOR_LEFT", "ANCHOR_RIGHT", "ANCHOR_BOTTOMLEFT", "ANCHOR_BOTTOM", "ANCHOR_BOTTOMRIGHT", "ANCHOR_TOPLEFT",
  "ANCHOR_TOP", "ANCHOR_TOPRIGHT", "ANCHOR_CURSOR", "ANCHOR_NONE", "ANCHOR_PRESERVE", "ANCHOR_CURSOR_RIGHT"];

export function setTooltipUnits(runtime: UiRuntime, guidOf: (token: string) => bigint | undefined): void {
  UNIT_GUIDS.set(runtime, guidOf);
}

/** The world's data for a content setter (SetInventoryItem, SetHyperlink, …). */
export function setTooltipContent(runtime: UiRuntime, setter: string, provider: TooltipProvider): void {
  let providers = PROVIDERS.get(runtime);
  if (!providers) PROVIDERS.set(runtime, (providers = new Map()));
  providers.set(setter, provider);
}

interface TooltipState {
  owner: Frame | undefined;
  anchor: string;
  x: number;
  y: number;
  lines: number;
  /** The lines whose left text wraps. */
  wrapped: Set<number>;
  minimumWidth: number;
  /** SetMinimumWidth's force flag (0x61d040, the field at +0x3dc). */
  forceMinimumWidth: boolean;
  padding: number;
  item: { name: string; link: string } | undefined;
  equipped: boolean;
  unit: { name: string; token: string; guid: bigint } | undefined;
  spell: { name: string; rank: string } | undefined;
}

function stateOf(tip: Frame): TooltipState {
  let state = tip.state.get("tooltip") as TooltipState | undefined;
  if (!state) {
    state = { owner: undefined, anchor: "ANCHOR_NONE", x: 0, y: 0, lines: 0, wrapped: new Set(), minimumWidth: 0, forceMinimumWidth: false, padding: 0, item: undefined, equipped: false, unit: undefined, spell: undefined };
    tip.state.set("tooltip", state);
  }
  return state;
}

export function installTooltipMethods(runtime: UiRuntime, hooks: CreateHooks, layout: () => LayoutProvider | undefined): void {
  const def = (name: string, method: (tip: Frame, vm: Lua) => number) =>
    runtime.defineMethod<Frame>("GameTooltip", name, (_rt, self, vm) => method(self, vm));
  const none = 0;

  const lookup = (name: string): FontString | undefined => {
    runtime.lua.getGlobal(name);
    const object = runtime.objectAt(-1);
    runtime.lua.pop(1);
    return object instanceof FontString ? object : undefined;
  };

  /** Line `index`'s left and right text, made like the template's when the tooltip has fewer. */
  const line = (tip: Frame, index: number): [FontString, FontString] | undefined => {
    if (!tip.name) return undefined;
    let left = lookup(`${tip.name}TextLeft${index}`);
    let right = lookup(`${tip.name}TextRight${index}`);
    if (!left || !right) {
      const above = index > 1 ? line(tip, index - 1) : undefined;
      left ??= hooks.createFontString(tip, `${tip.name}TextLeft${index}`, "ARTWORK", "GameTooltipText");
      right ??= hooks.createFontString(tip, `${tip.name}TextRight${index}`, "ARTWORK", "GameTooltipText");
      left.anchors = [above
        ? { point: "TOPLEFT", relativeTo: above[0], relativePoint: "BOTTOMLEFT", x: 0, y: -LINE_GAP }
        : { point: "TOPLEFT", relativeTo: tip, relativePoint: "TOPLEFT", x: INSET, y: -INSET }];
      left.shown = false;
      right.shown = false;
    }
    return [left, right];
  };

  // AddLine, AddDoubleLine and SetText (Wow.exe 0x620340, 0x6203f0, 0x6204e0) colour a text gold
  // when no colour is given (0xffd200 at 0xad2d2c, NORMAL_FONT_COLOR).
  const setLine = (tip: Frame, index: number, side: 0 | 1, text: string, vm: Lua, colorAt: number, wrap = false) => {
    const r = vm.toNumber(colorAt);
    const color = r === undefined ? { r: 1, g: 0xd2 / 255, b: 0 } : { r, g: vm.toNumber(colorAt + 1) ?? 1, b: vm.toNumber(colorAt + 2) ?? 1 };
    putLine(tip, index, side, text, color, wrap);
  };
  /** A line's text in a color, or in the font object's own color; the left text may wrap. */
  const putLine = (tip: Frame, index: number, side: 0 | 1, text: string, color: { r: number; g: number; b: number } | undefined, wrap = false) => {
    const pair = line(tip, index);
    if (!pair) return;
    const fontString = pair[side];
    fontString.text = text;
    fontString.font.props.color = color ? { ...color, a: 1 } : undefined;
    if (side === 0) {
      const wrapped = stateOf(tip).wrapped;
      if (wrap) wrapped.add(index);
      else wrapped.delete(index);
    }
    runtime.setShown(fontString, true);
  };

  const statusBar = (tip: Frame): Frame | undefined => {
    if (!tip.name) return undefined;
    runtime.lua.getGlobal(`${tip.name}StatusBar`);
    const object = runtime.objectAt(-1);
    runtime.lua.pop(1);
    return object instanceof Frame ? object : undefined;
  };

  /** Empties the lines and forgets what they showed (item, unit, spell); the health bar hides. */
  const clear = (tip: Frame) => {
    const state = stateOf(tip);
    const had = state.lines > 0 || state.item !== undefined || state.unit !== undefined || state.spell !== undefined;
    state.item = undefined;
    state.equipped = false;
    state.unit = undefined;
    state.spell = undefined;
    const bar = statusBar(tip);
    if (bar?.shown) runtime.setShown(bar, false);
    for (let index = 1; index <= state.lines; index++) {
      for (const fontString of line(tip, index) ?? []) {
        fontString.text = "";
        fontString.font.props.color = undefined;
        runtime.setShown(fontString, false);
      }
    }
    for (const index of state.wrapped) {
      const pair = line(tip, index);
      if (pair) pair[0].width = 0;
    }
    state.wrapped.clear();
    state.lines = 0;
    if (had) runtime.callScript(tip, "OnTooltipCleared");
  };

  /** Size to the text and stand where the owner's anchor type says. */
  const arrange = (tip: Frame) => {
    const state = stateOf(tip);
    const measure = layout();
    if (measure && state.lines > 0) {
      // The unwrapped lines set the width; wrapped ones break at it, or at WRAP_WIDTH when that is
      // wider, and then widen the tooltip only as far as their widest broken line.
      let width = state.minimumWidth;
      for (let index = 1; index <= state.lines; index++) {
        if (state.wrapped.has(index)) continue;
        const [left, right] = line(tip, index)!;
        const rightWidth = right.shown && right.text ? COLUMN_GAP + measure.stringWidth(right) : 0;
        width = Math.max(width, measure.stringWidth(left) + rightWidth);
      }
      const limit = Math.max(width, WRAP_WIDTH);
      for (const index of state.wrapped) {
        if (index <= state.lines) width = Math.max(width, measure.stringWidth(line(tip, index)![0], limit));
      }
      // A wrapped text is as wide as the tooltip's inside (the native GetWidth answers that too).
      for (const index of state.wrapped) {
        if (index <= state.lines) line(tip, index)![0].width = width;
      }
      let height = 0;
      for (let index = 1; index <= state.lines; index++) {
        height += measure.stringHeight(line(tip, index)![0]) + (index > 1 ? LINE_GAP : 0);
      }
      tip.width = width + 2 * PAD + state.padding;
      tip.height = height + 2 * PAD;
      // Right texts end at the tooltip's inner right edge, level with their left text.
      for (let index = 1; index <= state.lines; index++) {
        const [left, right] = line(tip, index)!;
        right.anchors = [{ point: "TOPRIGHT", relativeTo: left, relativePoint: "TOPLEFT", x: width, y: 0 }];
      }
    }
    const owner = state.owner;
    const points = OWNER_ANCHORS[state.anchor];
    if (owner && points) {
      tip.anchors = [{ point: points[0], relativeTo: owner, relativePoint: points[1], x: state.x, y: state.y }];
    }
  };

  // SetOwner(frame[, anchor[, x, y]]) (0x61eb40): hides the tooltip first; the owner a frame other
  // than the tooltip; an unknown anchor reads as ANCHOR_LEFT.
  def("SetOwner", (tip, vm) => {
    const state = stateOf(tip);
    const owner = runtime.resolveObject(2);
    const name = tip.name ?? "<unnamed>";
    if (vm.type(2) !== LuaType.Table) return vm.raise(`Usage: ${name}:SetOwner(frame)`);
    if (!(owner instanceof Frame)) return vm.raise(`${name}:SetOwner(): Wrong object type, expected frame`);
    if (owner === tip) return vm.raise(`${name}:SetOwner(): Can't set owner to self`);
    runtime.setShown(tip, false);
    clear(tip);
    state.owner = owner;
    const anchor = (vm.toString(3) ?? "ANCHOR_LEFT").toUpperCase();
    state.anchor = OWNER_ANCHOR_NAMES.includes(anchor) ? anchor : "ANCHOR_LEFT";
    state.x = vm.toNumber(4) ?? 0;
    state.y = vm.toNumber(5) ?? 0;
    state.minimumWidth = 0;
    state.padding = 0;
    return none;
  });
  def("GetOwner", (tip) => { runtime.pushObject(stateOf(tip).owner); return 1; });
  def("IsOwned", (tip, vm) => { vm.push(stateOf(tip).owner !== undefined && runtime.resolveObject(2) === stateOf(tip).owner ? 1 : undefined); return 1; });
  def("GetAnchorType", (tip, vm) => { vm.pushString(stateOf(tip).anchor); return 1; });
  def("ClearLines", (tip) => { clear(tip); return none; });
  def("NumLines", (tip, vm) => { vm.pushNumber(stateOf(tip).lines); return 1; });
  // AddLine(text, r, g, b, wrap). AddDoubleLine has no wrap argument in 3.3.5a (measured: a 9th
  // argument leaves a long left text on one line). Neither resizes a shown tooltip; the next Show
  // does (measured: one line 34.35 high, AddLine("b"), still 34.35). The micro buttons' OnEnter adds
  // its " " line after Show, so the native tooltip ends above it.
  def("AddLine", (tip, vm) => {
    const state = stateOf(tip);
    state.lines++;
    setLine(tip, state.lines, 0, vm.toString(2) ?? "", vm, 3, vm.toBoolean(6));
    return none;
  });
  def("AddDoubleLine", (tip, vm) => {
    const state = stateOf(tip);
    state.lines++;
    setLine(tip, state.lines, 0, vm.toString(2) ?? "", vm, 4);
    setLine(tip, state.lines, 1, vm.toString(3) ?? "", vm, 7);
    return none;
  });
  // SetText(text, r, g, b, a, wrap).
  def("SetText", (tip, vm) => {
    clear(tip);
    const state = stateOf(tip);
    state.lines = 1;
    setLine(tip, 1, 0, vm.toString(2) ?? "", vm, 3, vm.toBoolean(7));
    arrange(tip);
    runtime.setShown(tip, true);
    return none;
  });
  def("AppendText", (tip, vm) => {
    const first = line(tip, 1);
    if (first) first[0].text += vm.toString(2) ?? "";
    if (tip.shown) arrange(tip);
    return none;
  });
  def("Show", (tip) => { arrange(tip); runtime.setShown(tip, true); return none; });
  def("FadeOut", (tip) => { runtime.setShown(tip, false); return none; });
  // SetMinimumWidth(width [,force]) (0x61d040): the flag through 0x815500 (false when absent);
  // GetMinimumWidth (0x61d0d0): width, then 1 when forced, else nil.
  def("SetMinimumWidth", (tip, vm) => {
    const width = vm.toNumber(2);
    if (width === undefined) return vm.raise(`Usage: ${tip.name ?? "<unnamed>"}:SetMinimumWidth(width [,force])`);
    const state = stateOf(tip);
    state.minimumWidth = width;
    state.forceMinimumWidth = clientBoolean(vm, 3, false);
    return none;
  });
  def("GetMinimumWidth", (tip, vm) => {
    const state = stateOf(tip);
    vm.pushNumber(state.minimumWidth);
    vm.push(state.forceMinimumWidth ? 1 : undefined);
    return 2;
  });
  // SetAnchorType(anchorType [,Xoffset] [,Yoffset]) (0x61d3d0): an unknown name is ANCHOR_LEFT; the
  // offsets always, the anchor only when the tooltip has an owner; then it is placed again (0x61b040).
  def("SetAnchorType", (tip, vm) => {
    if (vm.type(2) !== LuaType.String && vm.type(2) !== LuaType.Number) return vm.raise(`Usage: ${tip.name ?? "<unnamed>"}:SetAnchorType( anchorType [,Xoffset] [,Yoffset] )`);
    const state = stateOf(tip);
    const anchor = (vm.toString(2) ?? "").toUpperCase();
    state.x = vm.toNumber(3) ?? 0;
    state.y = vm.toNumber(4) ?? 0;
    if (state.owner) state.anchor = OWNER_ANCHOR_NAMES.includes(anchor) ? anchor : "ANCHOR_LEFT";
    if (tip.shown) arrange(tip);
    return none;
  });
  def("SetPadding", (tip, vm) => { stateOf(tip).padding = vm.toNumber(2) ?? 0; return none; });
  def("AddTexture", () => none);
  def("AddFontStrings", () => none);
  def("SetUnitConsolidatedBuff", () => none);
  def("GetUnit", (tip, vm) => {
    const unit = stateOf(tip).unit;
    if (!unit) return 0;
    vm.pushString(unit.name); vm.pushString(unit.token);
    return 2;
  });
  def("GetSpell", (tip, vm) => {
    const spell = stateOf(tip).spell;
    if (!spell) return 0;
    vm.pushString(spell.name); vm.pushString(spell.rank);
    return 2;
  });
  def("IsEquippedItem", (tip, vm) => { vm.push(stateOf(tip).equipped ? 1 : undefined); return 1; });
  def("GetItem", (tip, vm) => {
    const item = stateOf(tip).item;
    if (!item) return 0;
    vm.pushString(item.name); vm.pushString(item.link);
    return 2;
  });
  // IsUnit(token): the unit shown is the one the token names now.
  def("IsUnit", (tip, vm) => {
    const unit = stateOf(tip).unit;
    const token = vm.toString(2);
    vm.push(unit && token && UNIT_GUIDS.get(runtime)?.(token) === unit.guid ? 1 : undefined);
    return 1;
  });
  for (const name of CONTENT_SETTERS) {
    def(name, (tip, vm) => {
      const content = PROVIDERS.get(runtime)?.get(name)?.(vm);
      if (!content || content.lines.length === 0) return none;
      // The new content replaces the old; the owner and anchor stay.
      clear(tip);
      const state = stateOf(tip);
      for (const each of content.lines) {
        state.lines++;
        putLine(tip, state.lines, 0, each.left, each.color, each.wrap === true && each.right === undefined);
        if (each.right !== undefined) putLine(tip, state.lines, 1, each.right, each.rightColor);
      }
      state.item = content.item;
      state.equipped = content.equipped === true;
      state.unit = content.unit;
      state.spell = content.spell;
      arrange(tip);
      const bar = content.statusBar ? statusBar(tip) : undefined;
      if (bar && content.statusBar) {
        // As StatusBar:SetMinMaxValues and SetValue: OnValueChanged only for a new value.
        const { min, max, value } = content.statusBar;
        bar.state.set("min", min);
        bar.state.set("max", max);
        const clamped = Math.min(Math.max(value, min), Math.max(min, max));
        if (bar.state.get("value") !== clamped) {
          bar.state.set("value", clamped);
          runtime.callScript(bar, "OnValueChanged", clamped);
        }
        runtime.setShown(bar, true);
      }
      runtime.setShown(tip, true);
      if (content.money) {
        runtime.callScript(tip, "OnTooltipAddMoney", content.money);
        arrange(tip);
      }
      const script = content.unit ? "OnTooltipSetUnit" : content.item ? "OnTooltipSetItem" : content.spell ? "OnTooltipSetSpell" : undefined;
      if (script) runtime.callScript(tip, script);
      for (const value of content.returns ?? []) vm.push(value === true ? 1 : value === false ? undefined : value);
      return content.returns?.length ?? none;
    });
  }
}

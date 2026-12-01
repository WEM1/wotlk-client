// Protected actions: what Wow.exe lets tainted Lua (an add-on's code) do, and when.
//
// CGGameUI::CanPerformAction (Wow.exe 0x5191C0) checks an action number only while the running Lua is
// tainted (lua_tainted, set by Wow.exe's modified Lua VM when it runs an add-on's code):
//   0-5, 16, 17      never from tainted code: ADDON_ACTION_FORBIDDEN (feedback 0)
//   6-9, 15, 18-21, 23   only inside a hardware event (the click or key press being handled;
//                    CSimpleTop field 0x1250): else ADDON_ACTION_BLOCKED (feedback 1)
//   11-14, 22        only while protected actions are allowed (not in combat, SetRegenEnabled
//                    0x524600): else ADDON_ACTION_BLOCKED (feedback 2)
// Action 0 also ends the hardware event. The hardware event is set while a real mouse click runs a
// button's OnClick (CSimpleButton 0x96FB60), while a key binding runs (CGUIBindings::ExecKey
// 0x563150) and while Enter runs an edit box's OnEnterPressed (0x967760); a Lua Button:Click() is
// none. ShowBlockedActionFeedback (0x513530) fires the event with the tainting add-on's name and the
// function, as "Name()".
//
// Not Wow.exe's taint: this Lua VM has none. Here the running code is tainted when any frame on the
// Lua call stack is an add-on's own code (a chunk `@Interface\AddOns\<Name>\…`, not Blizzard_…).
// That catches an add-on's own timers, events and Lua clicks, but not taint that spreads through
// values (Blizzard code reading a variable an add-on wrote), and it treats an add-on's securecall
// into Blizzard code as tainted, which Wow.exe does not.
//
// Checked (action): ToggleAutoRun, JumpOrAscendStart (0); SpellStopCasting, SpellStopTargeting,
// SpellTargetUnit, SpellTargetItem, PetAttack, CastPetAction, TogglePetAutocast (2); RunMacro,
// RunMacroText, StopMacro (3); SetRaidSubgroup, SwapRaidSubgroup (11); CreateMacro, EditMacro,
// DeleteMacro (12); SetBinding, LoadBindings (13); PickupAction, PlaceAction, PickupSpell,
// PickupMacro, ChangeActionBarPage (14); CalendarAddEvent (19); AutoEquipCursorItem (22).
// Not checked, so add-on code still gets through: AttackTarget and StartAttack (action 1, decided
// deep in the player's attack state); EquipCursorItem (22, only on some of its paths); the movement
// functions this client does not implement. CastSpell, CastSpellByName and CastSpellByID are
// protected by Wow.exe's Lua VM itself, not by CanPerformAction, and are not checked either.
// AcceptTrade (7) is a stub: trading is not built.

import type { Lua } from "../lua/Lua.ts";

/** What blocked an action, for the event Wow.exe fires. */
const FORBIDDEN = new Set([0, 1, 2, 3, 4, 5, 16, 17]);
const NEEDS_HARDWARE = new Set([6, 7, 8, 9, 15, 18, 19, 20, 21, 23]);
const NEEDS_OUT_OF_COMBAT = new Set([11, 12, 13, 14, 22]);

export interface ProtectedActionsHost {
  readonly lua: Lua;
  fireEvent(event: string, ...args: (string | number | boolean | undefined)[]): void;
}

export class ProtectedActions {
  readonly #host: ProtectedActionsHost;
  /** CSimpleTop's flag at 0x1250: set to 1 and back to 0 around each handler, not counted. */
  #hardware = false;
  #showing = false;
  #taintRef: number | undefined;
  /** Whether protected actions are allowed: false in combat (set by the world). */
  allowProtected: () => boolean = () => true;

  constructor(host: ProtectedActionsHost) {
    this.#host = host;
  }

  /** Whether a click or key press is being handled now. */
  get hardwareEvent(): boolean { return this.#hardware; }

  /** Runs `handle` as a hardware event (a real click, key binding or Enter). */
  duringHardwareEvent<T>(handle: () => T): T {
    this.#hardware = true;
    try {
      return handle();
    } finally {
      this.#hardware = false;
    }
  }

  /**
   * CanPerformAction(action) for the function `name`: true when the running code may do it; else the
   * client's event fires and the caller does nothing.
   */
  canPerform(action: number, name: string): boolean {
    const addOn = this.taintedBy();
    if (addOn !== undefined) {
      if (FORBIDDEN.has(action)) return this.#blocked(addOn, name, "ADDON_ACTION_FORBIDDEN");
      if (NEEDS_HARDWARE.has(action) && !this.hardwareEvent) return this.#blocked(addOn, name, "ADDON_ACTION_BLOCKED");
      if (NEEDS_OUT_OF_COMBAT.has(action) && !this.allowProtected()) return this.#blocked(addOn, name, "ADDON_ACTION_BLOCKED");
    }
    if (action === 0) this.#hardware = false;
    return true;
  }

  /** The add-on whose own code is on the Lua call stack, if any (see the top of this file). */
  taintedBy(): string | undefined {
    const lua = this.#host.lua;
    if (this.#taintRef === undefined) {
      lua.load(`local getinfo, sub, find = debug.getinfo, string.sub, string.find
        local addOns = "@Interface" .. string.char(92) .. "AddOns" .. string.char(92)
        return function()
          local level = 1
          while true do
            local info = getinfo(level, "S")
            if not info then return nil end
            local source = info.source or ""
            if sub(source, 1, #addOns) == addOns then
              local rest = sub(source, #addOns + 1)
              local stop = find(rest, string.char(92), 1, true)
              local name = stop and sub(rest, 1, stop - 1) or rest
              if sub(name, 1, 9) ~= "Blizzard_" then return name end
            end
            level = level + 1
          end
        end`, "=protected actions");
      lua.pcall(0, 1);
      this.#taintRef = lua.ref();
    }
    lua.pushRef(this.#taintRef);
    lua.pcall(0, 1);
    const name = lua.toString(-1);
    lua.pop(1);
    return name ?? undefined;
  }

  /** ShowBlockedActionFeedback: once at a time, the event with the add-on and "Name()". */
  #blocked(addOn: string, name: string, event: string): false {
    if (this.#showing) return false;
    this.#showing = true;
    try {
      this.#host.fireEvent(event, addOn, `${name}()`);
    } finally {
      this.#showing = false;
    }
    return false;
  }
}

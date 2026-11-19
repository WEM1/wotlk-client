// SecureCmdOptionParse: the macro conditionals behind /cast, /use, /target, /stopmacro and the
// secure state drivers ("[combat] A; [nocombat,@focus] B; C"). An engine function in the client;
// here written in Lua over the API it reads, with the rules of the 3.3.5a client:
// - Clauses are separated by ";", each its bracket groups and then its value. A clause without
//   groups always matches; with groups, when any group matches (OR); a group matches when all of its
//   comma-separated conditions hold (AND); "[]" always holds.
// - "no" before a condition negates it; ":a/b" gives it alternatives (any matching). "target=unit"
//   or "@unit" names the unit the unit conditions test (else "target") and is returned with the value.
// - The first matching clause's value (trimmed) and target are returned; nothing when none matches.
// Conditions: combat, exists, dead, harm, help, mod/modifier[:shift/ctrl/alt], stance/form[:n],
// channeling[:spell], mounted, indoors, outdoors, flying, flyable, swimming, stealth,
// group[:party/raid], pet[:name/family], button/btn[:n], actionbar/bar[:n], bonusbar[:n], vehicleui,
// unithasvehicleui, equipped/worn[:type]. An unknown one does not hold. A condition whose engine
// function this client does not have yet (indoors, flying, …) does not hold either.

import type { UiRuntime } from "../ui/UiRuntime.ts";

const LUA = String.raw`
local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end
local function has(fn, ...) if fn then return fn(...) and true or false end return false end
local function any(args, test) for _, a in ipairs(args) do if test(a) then return true end end return false end
local BUTTONS = { LeftButton = 1, RightButton = 2, MiddleButton = 3, Button4 = 4, Button5 = 5 }
local tests = {
  combat = function() return has(UnitAffectingCombat, "player") end,
  exists = function(_, unit) return has(UnitExists, unit) end,
  dead = function(_, unit) return has(UnitIsDead, unit) end,
  harm = function(_, unit) return has(UnitCanAttack, "player", unit) end,
  help = function(_, unit) return has(UnitCanAssist, "player", unit) end,
  mod = function(args)
    if not args then return has(IsModifierKeyDown) end
    return any(args, function(a)
      a = a:lower()
      if a == "shift" then return has(IsShiftKeyDown) elseif a == "ctrl" then return has(IsControlKeyDown) elseif a == "alt" then return has(IsAltKeyDown) end
      return false
    end)
  end,
  stance = function(args)
    local form = GetShapeshiftForm and GetShapeshiftForm() or 0
    if not args then return form > 0 end
    return any(args, function(a) return tonumber(a) == form end)
  end,
  channeling = function(args)
    local name = UnitChannelInfo and UnitChannelInfo("player")
    if not args then return name ~= nil end
    return any(args, function(a) return a == name end)
  end,
  mounted = function() return has(IsMounted) end,
  indoors = function() return has(IsIndoors) end,
  outdoors = function() return has(IsOutdoors) end,
  flying = function() return has(IsFlying) end,
  flyable = function() return has(IsFlyableArea) end,
  swimming = function() return has(IsSwimming) end,
  stealth = function() return has(IsStealthed) end,
  group = function(args)
    local raid = (GetNumRaidMembers and GetNumRaidMembers() or 0) > 0
    local party = raid or (GetNumPartyMembers and GetNumPartyMembers() or 0) > 0
    if not args then return party end
    return any(args, function(a) a = a:lower(); return (a == "raid" and raid) or (a == "party" and party) end)
  end,
  pet = function(args)
    if not has(UnitExists, "pet") then return false end
    if not args then return true end
    return any(args, function(a) return a == UnitName("pet") or (UnitCreatureFamily and a == UnitCreatureFamily("pet")) end)
  end,
  button = function(args)
    local pressed = BUTTONS[__WOTLK_MACRO_BUTTON or "LeftButton"] or 1
    if not args then return pressed == 1 end
    return any(args, function(a) return tonumber(a) == pressed or BUTTONS[a] == pressed end)
  end,
  actionbar = function(args)
    local page = GetActionBarPage and GetActionBarPage() or 1
    if not args then return page == 1 end
    return any(args, function(a) return tonumber(a) == page end)
  end,
  bonusbar = function(args)
    local offset = GetBonusBarOffset and GetBonusBarOffset() or 0
    if not args then return offset > 0 end
    return any(args, function(a) return tonumber(a) == offset end)
  end,
  vehicleui = function() return has(UnitHasVehicleUI, "player") end,
  unithasvehicleui = function(_, unit) return has(UnitHasVehicleUI, unit) end,
  equipped = function(args)
    if not args then return false end
    return any(args, function(a) return has(IsEquippedItemType, a) end)
  end,
}
tests.modifier, tests.form, tests.btn, tests.bar, tests.worn = tests.mod, tests.stance, tests.button, tests.actionbar, tests.equipped

local function holds(condition, unit)
  local name, rest = condition:match("^([^:]+):?(.*)$")
  if not name then return false end
  name = trim(name):lower()
  local args
  if rest ~= "" then
    args = {}
    for a in rest:gmatch("[^/]+") do args[#args + 1] = trim(a) end
  end
  local negate = false
  local test = tests[name]
  if not test and name:sub(1, 2) == "no" then test, negate = tests[name:sub(3)], true end
  if not test then return false end
  local result = test(args, unit) and true or false
  if negate then return not result end
  return result
end

local function group(text)
  local target
  for condition in text:gmatch("[^,]+") do
    local c = trim(condition)
    local named = c:match("^@(.+)$") or c:match("^[Tt][Aa][Rr][Gg][Ee][Tt]%s*=%s*(.+)$")
    if named then target = trim(named) end
  end
  local unit = target or "target"
  for condition in text:gmatch("[^,]+") do
    local c = trim(condition)
    if c ~= "" and not c:match("^@") and not c:match("^[Tt][Aa][Rr][Gg][Ee][Tt]%s*=") then
      if not holds(c, unit) then return false end
    end
  end
  return true, target
end

function SecureCmdOptionParse(options)
  if type(options) ~= "string" then return nil end
  for clause in (options .. ";"):gmatch("([^;]*);") do
    local rest = clause:gsub("^%s+", "")
    local groups = {}
    while rest:sub(1, 1) == "[" do
      local close = rest:find("]", 1, true)
      if not close then break end
      groups[#groups + 1] = rest:sub(2, close - 1)
      rest = rest:sub(close + 1):gsub("^%s+", "")
    end
    local value = trim(rest)
    if #groups == 0 then return value end
    for _, text in ipairs(groups) do
      local ok, target = group(text)
      if ok then return value, target end
    end
  end
  return nil
end
`;

export function installMacroConditions(runtime: UiRuntime): void {
  runtime.lua.run(LUA, "=engine macro conditionals");
}

// The engine's CVar defaults come from the installed Wow.exe (src/gateway/CVarDefaults.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cvarDefaultValues, readCVarDefaults } from "../src/gateway/CVarDefaults.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

test("the CVar registrations of Wow.exe 12340 decode to their defaults", withClient, () => {
  const cvars = readCVarDefaults(readFileSync(`${CLIENT_DIR}/Wow.exe`));
  assert.ok(cvars.size > 400, `${cvars.size} registrations`);
  const value = (name: string) => cvars.get(name.toLowerCase())?.defaultValue;
  // One of each shape: immediate flags, flags and help from a register, a store between the pushes.
  assert.equal(value("farclip"), "350");
  assert.equal(cvars.get("farclip")?.help, "Far clip plane distance");
  assert.equal(value("weatherDensity"), "2");
  assert.equal(value("gxRefresh"), "75");
  assert.equal(value("realmName"), "");
  assert.equal(value("readTOS"), "0");
  // Defaults chosen at run time are not guessed.
  assert.equal(cvars.get("gxwindow"), undefined);
  for (const cvar of cvars.values()) assert.match(cvar.defaultValue, /^[\x20-\x7e]*$/, cvar.name);
});

test("defaults pushed from a register: loaded from a global, and chosen by locale", withClient, () => {
  const bytes = readFileSync(`${CLIENT_DIR}/Wow.exe`);
  const cvars = readCVarDefaults(bytes);
  // `mov ecx, [0x00AD1C2C]` … `push ecx`: a char* to "4"; help pushed as `push 0`.
  assert.equal(cvars.get("camerasmoothstyle")?.defaultValue, "4");
  assert.equal(cvars.get("camerasmoothtrackingstyle")?.defaultValue, "4");
  assert.equal(cvars.get("cameraview")?.defaultValue, "2");
  // The clock: 12-hour for the US, Korean and Latin American locales (the client's locale table at 0x00AD3028), 24-hour otherwise.
  const clock = cvars.get("timemgrusemilitarytime");
  assert.equal(clock?.localeDefaults?.["enUS"], "0");
  assert.equal(clock?.localeDefaults?.["koKR"], "0");
  assert.equal(cvarDefaultValues(bytes, "deDE").get("timeMgrUseMilitaryTime"), "1");
  assert.equal(cvarDefaultValues(bytes, "enGB").get("timeMgrUseMilitaryTime"), "1");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  CLIENT_LOCALES, DBC_SLOT, UnsupportedLocaleError, isClientLocale, requireClientLocale,
} from "../src/locale/ClientLocale.ts";

const UNSUPPORTED = ["ruRU", "esES", "esMX", "enUS", "frFR", "enGb", "", " ", undefined, null];

test("enGB and deDE are the only client locales", () => {
  assert.deepEqual([...CLIENT_LOCALES], ["enGB", "deDE"]);
  for (const locale of CLIENT_LOCALES) assert.equal(isClientLocale(locale), true);
  for (const locale of UNSUPPORTED) assert.equal(isClientLocale(locale), false, String(locale));
});

test("an unset or unsupported locale is an error, never a fallback", () => {
  assert.equal(requireClientLocale("enGB", "TEST"), "enGB");
  assert.equal(requireClientLocale(" deDE ", "TEST"), "deDE");
  for (const locale of UNSUPPORTED) {
    assert.throws(() => requireClientLocale(locale, "TEST"), UnsupportedLocaleError, String(locale));
  }
  assert.throws(() => requireClientLocale("ruRU", "locale"), /locale must be enGB or deDE, not ruRU/);
  assert.throws(() => requireClientLocale(undefined, "locale"), /locale must be enGB or deDE but is not set/);
});

test("each client locale reads the one DBC slot its MPQ chain fills", () => {
  assert.deepEqual({ ...DBC_SLOT }, { enGB: 0, deDE: 3 });
});

// The client locales this project supports, and how each maps onto WoW's own data.
//
// Owner decision (docs/SPEC-M1.md §2): enGB and deDE only. An unset or unknown locale is an error;
// there is no fallback language anywhere in the project.

/** The installed client's two locale MPQ chains (`Data\enGB`, `Data\deDE`). */
export const CLIENT_LOCALES = Object.freeze(["enGB", "deDE"] as const);
export type ClientLocale = (typeof CLIENT_LOCALES)[number];

/**
 * The DBC string slot each locale's files fill, in the 3.3.5a slot order (enUS 0, koKR 1, frFR 2,
 * deDE 3, …). Measured on the installed client (18 Nov 2026): the enGB chain's `AreaTable.dbc` fills
 * only the enUS slot (2,307 of 2,307 rows), the deDE chain's only the deDE slot. AzerothCore also
 * maps enGB to enUS.
 */
export const DBC_SLOT: Readonly<Record<ClientLocale, number>> = Object.freeze({ enGB: 0, deDE: 3 });

export class UnsupportedLocaleError extends Error {
  override name = "UnsupportedLocaleError";
}

export function isClientLocale(value: unknown): value is ClientLocale {
  return typeof value === "string" && (CLIENT_LOCALES as readonly string[]).includes(value);
}

/** `value` as a client locale, or an error naming `source` (an env variable, a URL part, …). */
export function requireClientLocale(value: string | undefined | null, source: string): ClientLocale {
  const trimmed = value?.trim();
  if (isClientLocale(trimmed)) return trimmed;
  throw new UnsupportedLocaleError(trimmed
    ? `${source} must be enGB or deDE, not ${trimmed}.`
    : `${source} must be enGB or deDE but is not set.`);
}

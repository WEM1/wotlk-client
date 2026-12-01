// The client locales wotlk-client runs in, and the DBC string slot each one fills.
//
// The owner chose enGB and deDE only (docs/SPEC-M1.md §2). A missing or other locale is an error:
// the project has no fallback language.

/** The two locale MPQ chains of the installed client (`Data\enGB`, `Data\deDE`). */
export const CLIENT_LOCALES = Object.freeze(["enGB", "deDE"] as const);
export type ClientLocale = (typeof CLIENT_LOCALES)[number];

/**
 * The column of a DBC string field a locale's files fill (3.3.5a order: enUS 0, koKR 1, frFR 2,
 * deDE 3, …). Measured on the installed client on 18 Nov 2026: the enGB chain fills only the enUS
 * column of `AreaTable.dbc`, the deDE chain only the deDE one. AzerothCore treats enGB as enUS too.
 */
export const DBC_SLOT: Readonly<Record<ClientLocale, number>> = Object.freeze({ enGB: 0, deDE: 3 });

export class UnsupportedLocaleError extends Error {
  override name = "UnsupportedLocaleError";
}

const SUPPORTED: ReadonlySet<string> = new Set(CLIENT_LOCALES);

export function isClientLocale(value: unknown): value is ClientLocale {
  return typeof value === "string" && SUPPORTED.has(value);
}

/** `value` as a client locale; else an error that names where it came from (`source`). */
export function requireClientLocale(value: string | undefined | null, source: string): ClientLocale {
  const locale = (value ?? "").trim();
  if (isClientLocale(locale)) return locale;
  const found = locale === "" ? "is not set" : `not ${locale}`;
  throw new UnsupportedLocaleError(`${source} must be enGB or deDE${locale === "" ? " but " : ", "}${found}.`);
}

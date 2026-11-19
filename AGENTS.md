# wotlk-web

Browser client for World of Warcraft 3.3.5a (build 12340) against AzerothCore, in TypeScript. The
owner's long-term goal is raid boss training in the browser.

## Owner decisions

Settled; do not reopen them unless the owner asks. Details: [docs/SPEC-M1.md](docs/SPEC-M1.md).

- enGB and deDE only. No Russian, no Spanish. An unset or unknown locale is an error, never a
  fallback.
- No hand-written game text. Interface text comes from the client's own GlueXML/FrameXML and
  GlobalStrings in the selected locale's MPQ chain; server text from AzerothCore's `*_locale` data.
- The interface is the client's own XML/Lua, run in Lua 5.1 (WebAssembly).
- A language switch behaves like `/reload`: everything is rebuilt in the new language.
- Browser-only text without a client source is English and listed in `docs/BROWSER-TEXT.md`.
- Code from the old project (`F:\wotlk-browser-clean`) enters only after review and is recorded in
  `docs/PORTING.md`. WoWee-derived code is allowed.

## Working rules

- Fix causes at their source. Don't patch symptoms.
- Say something is done only after checking it in the running browser against the live server, plus
  tests. Name what was not verified.
- Put decisions to the owner one at a time, with a recommendation.
- Commit or push only when the owner asks. Comments and docs are in English.

## Engine behaviour: where to look

What the client's XML/Lua does not define (sizes, constants, call semantics) is the engine's. Before
measuring it in the native client, check these sources; they save time and often name the exact value:

- [samwhosung/benilla](https://github.com/samwhosung/benilla) (Rust, 1.12.1): values traced from the
  1.12 `WoW.exe`, with addresses and float bits in the comments. Its tooltip constants (wrap 230.4,
  pad 10.24, column gap 38.4) matched the 3.3.5a client exactly. The most reliable of the three.
- [Onixaz/benilla-wotlk](https://github.com/Onixaz/benilla-wotlk) (Rust, 3.3.5a) and
  [Kelsidavis/WoWee](https://github.com/Kelsidavis/WoWee) (C++, 3.3.5a): useful for structure and
  API coverage, but some values are guesses (tooltip wrap 260, and 180–320) that the native client
  contradicts.

A 1.12 value can differ in 3.3.5a, and a reimplementation can be wrong: confirm what you take against
the native client at `F:\Wow\wow_second` (the owner logs in; `/run print(...)` answers exact sizes)
and cite both the source and the measurement in the comment.

## Environment (verified 18 Nov 2026)

| What | Value |
| --- | --- |
| Client | `F:\Wow\wow_second`, `Data\enGB` and `Data\deDE` MPQ chains |
| AzerothCore | Containers `wotlk-browser-ac-authserver` (host `127.0.0.1:3725`), `wotlk-browser-ac-worldserver` (`127.0.0.1:8086`), `wotlk-browser-ac-database` (`127.0.0.1:13307`) |
| Do not modify | `F:\wotlk-browser` (old, dirty copy) |

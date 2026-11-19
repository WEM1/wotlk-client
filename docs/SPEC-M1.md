# Milestone 1 — Clean foundation: login to world, enGB/deDE

**Status:** Draft for owner review. Nothing is built until the owner approves this document.
**Date:** 18 Nov 2026 (revised after a source check the same day)
**Repository:** `F:\wotlk-web` (new). The old project `F:\wotlk-browser-clean` is reference material only.

## 1. Why a new repository

The old project is about 400,000 lines of TypeScript built for a Russian client, a TSWoW dataset and
a Spanish fork. Russian and Spanish text, Russian-only behavior and silent locale fallbacks are
spread through it (3,261 code lines with Cyrillic alone, 18 Nov 2026). Cleaning it exposes the next
problem with every fix. The new repository starts with the rules below in place; nothing enters it
that breaks them.

## 2. Owner decisions (fixed)

1. A browser client for WoW 3.3.5a (build 12340) against AzerothCore, written in TypeScript.
   Lua runs as C compiled to WebAssembly; a measured hot path may later move to Rust/WASM.
2. enGB and deDE only. No Russian, no Spanish, anywhere. An unset or unknown locale is an error.
3. No hand-written game text, in any language. Client text comes from the installed client's
   enGB/deDE files; server text from AzerothCore's `*_locale` tables (with AzerothCore's own
   base-row fallback) and AzerothCore's DBC data.
4. A language switch behaves like WoW's `/reload`: loading screen, everything rebuilt in the new
   language, no mixed languages afterwards. Same browser tab where possible.
5. Browser-only text that has no client source (for example "gateway unreachable") is English and
   is listed in `docs/BROWSER-TEXT.md`, so the list stays small and visible.

## 3. The central design choice: run the client's own interface

The original client builds its login screens from `Interface\GlueXML` and its in-game interface from
`Interface\FrameXML`, both XML and Lua inside the locale's MPQ chain. The new client does the same:
it runs those files unchanged in a Lua 5.1 virtual machine and draws the widgets they create.

Consequences:

- Every interface text is the client's own, in the language of the MPQ chain that was loaded.
- A language switch is "load the other chain and run the interface again".
- The browser implements what the original `Wow.exe` provides to the interface: the widget API, the
  layout engine, events, CVars, saved variables, key bindings, and the unit/network functions. It
  does not add interface text.

### 3.1 How the interface is drawn and used

- **Rendering:** one WebGL canvas for the interface (in M2 the 3D world draws below it in the same
  page). Textures, texture coordinates, vertex colors, blend modes and gradients map onto WebGL the
  way the original client draws them.
- **Layout:** the client's model — anchors, strata and frame levels, the 768-unit-high UI coordinate
  space and UI scale — implemented as one layout engine, not per window.
- **Text:** the client's own fonts (`Fonts\*.ttf` from the locale's chain) loaded as web fonts and
  rasterized into a glyph atlas. Every text that reaches the screen passes through the FontString
  layer, which is also where the acceptance scan (§7) reads it.
- **Text input:** an EditBox with focus is backed by a hidden HTML input, so keyboard layouts,
  umlauts and dead keys work like in any browser field.
- **Textures:** BLP files (palette, DXT1/3/5) are fetched raw from the gateway and decoded in the
  browser.
- **CVars and saved variables:** stored per account and character in the browser (IndexedDB), in the
  same shape as the client's `WTF` files, so the interface's own `SavedVariables` work. Initial CVar
  values are the client's `Config.wtf` over the engine's defaults, which the gateway reads from the
  CVar registrations in the installed `Wow.exe` (`/v1/<locale>/cvar-defaults`; a few defaults, such as the 24-hour clock, depend on the locale). A handful of CVars whose
  default the engine picks at run time (`gxWindow`, `gxMaximize`, `gxFixLag`,
  `Sound_EnableDSPEffects`) have none.

## 4. Architecture

### 4.1 Gateway (Node.js)

- **Session proxy:** WebSocket ↔ TCP for the authserver and worldserver, byte-exact.
- **Client data service:** reads the installed client's MPQ chain for one locale.
  - The locale is in the path: `/v1/enGB/file?path=…`, `/v1/deDE/file?path=DBFilesClient\…`. It is
    part of every cache key by construction; a request without a supported locale is a 400.
  - Files are served as stored in the MPQ (Lua, XML, TOC, BLP under `Interface\`, TTF under `Fonts\`,
    DBC under `DBFilesClient\`); nothing is rewritten.
  - DBC data comes from the client chain, never from AzerothCore's server DBCs.
  - Tables too large to send whole are answered per id from the locale's DBCs:
    `/v1/<locale>/spells?ids=…` (Spell.dbc and its icon, cast time, range and skill line tables) and
    `/v1/<locale>/items?ids=…` (Item.dbc class and inventory type, ItemDisplayInfo.dbc icon).
    Item names, quality and tooltip data come from the server's item query
    (`CMSG_ITEM_QUERY_SINGLE`) in the session's locale, as in the native client.
- **Development login:** started with `--test-login` on a loopback address, the gateway answers
  `/v1/dev/test-login` with the test account from `.env` (`TEST_ACCOUNT`, `TEST_PASSWORD`). The dev
  page opened with `?autologin` types it into the client's own login screen, so the interface can
  be checked in a browser without anyone at the keyboard. Off by default; a production build of the
  page never asks for it.
- **Network:** binds to `127.0.0.1`, checks the request origin. Ports do not collide with the old
  project: gateway `8092`, web `5174`.
- No dataset, no TSWoW, no module system.

### 4.2 Browser

| Part | Responsibility |
| --- | --- |
| `app/AppController` | The one owner of application state: `Boot → Glue(locale) → World(locale, session) → …`. Performs every transition, including the language switch. |
| `net/` | SRP6 logon, realm list, world header encryption, packet framing. |
| `protocol/` | Opcodes and enums generated from the AzerothCore source. |
| `world/` | Session state M1 needs: character list, the player's update fields, name cache, chat. |
| `lua/` | Lua 5.1.5 in WebAssembly. |
| `ui/` | XML loader, widget tree, layout engine, events, the client API, the WebGL interface renderer. |
| `config/` | CVars, saved variables, key bindings (IndexedDB). |
| `data/` | Typed clients for the gateway's locale routes; every instance is bound to one locale. |

### 4.3 Language switch and session lifecycle

1. The selected locale is stored; a loading screen covers the page.
2. In the world: a normal logout; the world session ends.
3. The Lua VM, the widget tree and every locale-bound data client are disposed, not reused.
4. The new locale's chain is loaded and GlueXML runs again: the login screen in the new language,
   account name filled in.
5. The player logs in again. The logon challenge carries the new locale; AzerothCore writes it to
   `account.locale` and the next world session answers in it.
6. The loading screen is removed only when the new interface is ready. On failure the result is a
   usable login screen in the new locale.

Verified in the AzerothCore source (`authserver/Server/AuthSession.cpp`): only the normal logon
stores the locale; the password-less reconnect (`HandleReconnectProof`) does not. A switch therefore
needs the password once. It is not stored to avoid that prompt.

### 4.4 Server text built from AzerothCore's DBCs

Some server messages are assembled from AzerothCore's own DBC files rather than `*_locale` tables:
zone channel names, `/who` zone names, battleground names, mail templates, auction suffixes.
AzerothCore's data volume currently has English DBCs only, so these come out English in a deDE
session.

Verified in the AzerothCore source (`game/DataStores/DBCStores.cpp:225-241`): AzerothCore loads
additional locale strings from `data/dbc/<locale>/<file>.dbc` when that folder exists. Copying the
deDE client's `DBFilesClient` files to `data/dbc/deDE/` makes these messages German. This changes
the server's data volume (shared with the old project), so it needs the owner's approval (§8).

## 5. Milestone 1 scope

**In scope**

- Gateway: session proxy and the client data service.
- GlueXML from the client: login, realm list, character selection, enter world, the language choice
  on the login screen.
- In the world: FrameXML from the client with the base interface (chat frames, player frame, action
  bar, micro menu, game menu, logout). Chat and system messages in both directions.
- The language switch on the login screen and in the world (§4.3).
- Error paths: wrong password, gateway down, server down; each shows the client's own message where
  the client has one.

**Performance targets** (measured on this machine and reported, not assumed):

- Login screen interactive within 3 s of page load with warm caches.
- World interface ready within 5 s after the server confirms the login.
- After that, no frame longer than 50 ms while idle in the world (the old client's load spike).

**Out of scope for M1**

- 3D world rendering. The world is an empty background behind the interface, and model frames on the
  glue screens draw nothing (the login screen has no animated background yet).
- Sound and music, the player's own add-ons, gameplay windows beyond the base interface, Electron,
  distribution. (Blizzard's load-on-demand parts of the interface, `Interface\AddOns\Blizzard_*`,
  belong to the client and load as in the client.)

**Later milestones (direction, not commitments):** M2 the 3D world (terrain, buildings, models,
camera, movement); M3 targeting, spells and combat with their interface; M4 dungeon and raid content,
up to boss training in ICC.

## 6. Reusing code from the old project

Nothing is copied wholesale. A part enters only after a review that checks:

- no Cyrillic, no Spanish, no `ruRU`/`esES`/`esMX`, no locale default or fallback;
- no TSWoW, dataset or old-machine paths (`F:\Circle`, Tswow installs);
- tests rewritten against enGB/deDE source data, not copied with their expectations.

Each reused part is recorded in `docs/PORTING.md` with its source path and commit.

Candidates for M1, all small and self-contained:

| Old path | What | Size |
| --- | --- | --- |
| `tools/lua-wasm/` + `src/browser/lua/` | Reproducible PUC Lua 5.1.5 WebAssembly build (wasi-sdk) and its binding | ~1,000 lines + build script |
| `src/auth/` | SRP6 and SHA-1 for the logon | ~510 lines |
| `src/transport/`, `src/protocol/` | World header crypt and packet framing | ~600 lines |
| `tools/mpq.mjs` | MPQ chain reading over `@wowserhq/stormjs` (MIT) | ~570 lines |
| `tools/generate-protocol.mjs` | Opcodes and enums from the AzerothCore source | review needed |

Not reused: the FrameXML "seam" layers, hand-built windows, settings model, DOM renderer and 3D
renderer of the old project.

The AzerothCore source for the protocol generator is a fresh checkout inside the new repository
(git-ignored), not the old project's copy.

## 7. Tooling and acceptance

**Tooling:** Node.js 22+, TypeScript in strict mode, Vite, `node:test`. Client-derived data is never
committed (`.gitignore` from the first commit).

**Acceptance criteria for M1:**

1. With deDE selected, from the login screen to the world and back, every visible text is German:
   checked in the running browser, plus an automated check over the FontString layer that reports
   any text that is not in the deDE client files or the server's answers.
2. The same in enGB.
3. A switch on the login screen and a switch in the world each end in the new language only, without
   a page reload in the normal case.
4. `git grep` finds no Cyrillic and no `ruRU`/`esES`/`esMX`, except the DBC format's fixed locale-slot
   list.
5. Type check and tests pass; each feature has a browser check against the running AzerothCore.
6. The performance targets in §5 are measured and reported.

## 8. Decisions needed from the owner before building

Each with a recommendation:

1. **Repository:** `F:\wotlk-web`, local only for now. *Recommended.*
2. **Server stack:** keep using the existing AzerothCore containers unchanged for M1; move their
   runtime config out of `F:\wotlk-browser` later, with separate approval. *Recommended.*
3. **German server text (§4.4):** copy the deDE client's DBC files into AzerothCore's data volume
   under `dbc/deDE/` and restart the worldserver. *Recommended*, before the M1 acceptance check.
4. **Test account:** a dedicated AzerothCore account for automated browser checks, so tests can log
   in without your password. You create it, or approve that I create it in the auth database.
   *Recommended*; without it you do the login step of each check yourself.

## 9. Acceptance status (19 Nov 2026)

Checked in the running browser against the local AzerothCore with the agent tools (`tools/agent.ts`,
`tools/check-text.ts`), plus `npm test`.

| Criterion | Status |
| --- | --- |
| 1. deDE: every visible text German | Passes `tools/check-text.ts` (login, character select, world, character window, spellbook, bags, game menu): no enGB text. Texts that are not client strings are server or DBC data (names, zones, spells) and AzerothCore's English message of the day. |
| 2. The same in enGB | Passes: no deDE text. |
| 3. Language switch on the login screen and in the world, no page reload | Works: on the glue screens at once; in the world through the client's Exit Game dialog (Cancel keeps the language). Account name kept. |
| 4. No Cyrillic, no `ruRU`/`esES`/`esMX` | None in the code. Remaining matches: this document, and the tests that prove these locales are rejected (`tests/client-locale.test.ts`, `tests/gateway-files.test.ts`). |
| 5. Type check and tests | Pass (102 tests, 2 of them live). |
| 6. Performance | Login screen 267–335 ms (target 3 s, warm caches); world interface 1.1 s after the server's confirmation (target 5 s); idle in the world: no long task over 75 s, frame work median 2.1 ms, maximum 4.8 ms (target: no frame over 50 ms). Measured on this machine with `node tools/agent.ts perf`. |

Error paths: wrong password, gateway down, authserver down, worldserver down at login and while in
the world all end in the client's own dialog. Logout (countdown, cancel), Exit Game and Exit Now work.

Open: decision 8.3 (German server DBCs for AzerothCore) is still the owner's.

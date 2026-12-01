# What came from the old project

The old project (`F:\wotlk-browser-clean`) is reference material. A part enters this repository
only after the review in [SPEC-M1.md §6](SPEC-M1.md). Every part that did is listed here.

| Here | From | Decision |
| --- | --- | --- |
| `src/locale/ClientLocale.ts` | `src/locale/ClientLocale.ts` on branch `docs/locale-architecture-spec` (written 18 Nov 2026 for the old project, uncommitted there) | Adopted and trimmed: the DBC slot is a plain index here. |
| `src/gateway/ClientArchives.ts` | — | **Not ported.** The old `tools/mpq.mjs` is built around TSWoW patch directories, symlinks and TSWoW rankings. Rewritten for the stock 3.3.5a chain of one locale. One lesson kept: StormLib's `read()` returns a view into the WebAssembly heap that must be copied before the file is closed. |

| `src/net/Sha1.ts`, `src/net/Srp6.ts` | `src/auth/Sha1.ts`, `src/auth/Srp6.ts` (commit `cf3a9c9`) | Ported; hashing made synchronous. Checked against node:crypto and an independent server-side SRP6 computation (`tests/net-crypto.test.ts`). |
| `src/net/AuthProtocol.ts` | `src/auth/AuthProtocol.ts`, `src/auth/login.ts` | Ported. The locale is now required (the old default was `enUS`); PIN/matrix/authenticator accounts are refused with a clear error. |
| `src/net/PacketReader.ts`, `src/net/PacketWriter.ts` | `src/protocol/*` | Reader ported; TSWoW-only readers dropped. The writer was rewritten on a growable `Uint8Array` — and had an argument-evaluation bug (writes into the pre-growth buffer) that the first live login caught; fixed and covered by `tests/packet-io.test.ts`. |
| `src/net/ByteStream.ts` | `src/transport/ByteQueue.ts`, `WebSocketByteStream.ts` | Ported without the synchronous read path. |
| `src/net/WorldConnection.ts` | `src/world/WorldCrypt.ts`, `WorldConnection.ts` | Ported without `tryRead`. |
| `src/net/WorldSession.ts` | `WorldClient.connect`, `SessionProtocol.buildAddonBlock`, `CharacterProtocol.parseCharacterList` | Ported, reduced to what Milestone 1 needs up to the character list. |
| `tools/generate-protocol.ts` | — | New. Reads the enums straight from a sparse AzerothCore checkout in `.azerothcore/`; output git-ignored (GPL-derived). |

| `src/lua/lua51.wasm`, `tools/lua-wasm/*`, `third_party/lua-5.1.5/` | same paths under `src/browser/lua/`, `tools/lua-wasm/`, `third_party/` | Taken as built: PUC Lua 5.1.5 (MIT) plus WoW's number formatting and `bit` library. The wasm's SHA-256 and all 57 source hashes match `tools/lua-wasm/BUILD.json`. Rebuilding needs wasi-sdk 34.0, which is not installed here. |
| `src/lua/LuaWasm.ts` | `src/browser/lua/LuaWasm.ts` | Ported (the loader), old-project path handling removed. |
| `src/lua/Lua.ts` | — | New typed API over the same C exports, replacing the old fengari-shaped facade (`LuaApi.ts`, `LuaShapes.ts`). |
| `src/ui/Xml.ts` | — | New XML parser for interface files; parses every GlueXML file of both locales. |

## Rewritten (1 Dec 2026)

These ported files were replaced by new implementations with the same interfaces. Each new version was
checked against the old one on the same inputs before the old code went: SHA-1 and HMAC-SHA1 against
node:crypto at every block boundary; SRP6 (A, M1, M2, session key) on 300 random logins; the logon
challenge and proof packets, the header ciphers, the world packet framing (small and large headers),
the character list and the add-on block byte for byte; the byte queue against a model on random splits.

`src/net/Sha1.ts`, `Srp6.ts`, `AuthProtocol.ts`, `PacketReader.ts`, `PacketWriter.ts`, `ByteStream.ts`,
`WorldConnection.ts`; in `WorldSession.ts` the handshake, `parseCharacterList`, `buildAddonBlock` and
the read loop; `src/lua/LuaWasm.ts`; `src/locale/ClientLocale.ts`. Still as taken: `tools/lua-wasm/`
and `src/lua/lua51.wasm` (rebuilding needs wasi-sdk 34.0).

## Reviewed and not taken

| Old path | Why not |
| --- | --- |
| `tools/original-mpq-order.mjs` | A diagnostic model of patch order whose comment and code disagree. The order here is the stock one, and the root/locale overlap it would decide was measured as zero (see `ClientArchives.ts`). |

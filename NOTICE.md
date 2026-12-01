# Notices

The repository is under the [MIT license](LICENSE).

## Vendored

- `third_party/lua-5.1.5/`: Lua 5.1.5, MIT, Copyright (C) 1994-2012 Lua.org, PUC-Rio. Its own notice
  is `third_party/lua-5.1.5/COPYRIGHT`. The WebAssembly build in `src/lua/lua51.wasm` is made from it
  (`tools/lua-wasm/`).

## Not included

No World of Warcraft file is part of this repository. The gateway reads the MPQ archives of a client
the user installed (`CLIENT_DIR`); tables generated from that client or from an AzerothCore checkout go
to the git-ignored `src/generated/`. All rights in World of Warcraft content remain with their owners.

## Being rewritten

These files were ported from the TSWoW WebClient project (MIT, "Copyright (c) 2026 TSWoW WebClient
contributors"; see `docs/PORTING.md`). Until each is replaced by a new implementation, that notice
applies to it:

- `src/net/Sha1.ts`, `src/net/Srp6.ts`, `src/net/AuthProtocol.ts`
- `src/net/PacketReader.ts`, `src/net/PacketWriter.ts`, `src/net/ByteStream.ts`
- `src/net/WorldConnection.ts`, `src/net/WorldSession.ts`
- `src/lua/LuaWasm.ts`, `tools/lua-wasm/`
- `src/locale/ClientLocale.ts`

These files cite facts from Kelsidavis/WoWee; each fact is being confirmed in Wow.exe or the client's
data and cited there: `src/data/LightTables.ts`, `src/world/ObjectMovement.ts`, `src/world3d/Adt.ts`,
`src/world3d/Wmo.ts`.

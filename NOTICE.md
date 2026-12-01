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

## Still from the TSWoW WebClient project

`tools/lua-wasm/` (the build script and its C glue, `wow_lua.c` and `wowbit.c`) and the
`src/lua/lua51.wasm` built from it come from the TSWoW WebClient project (MIT, "Copyright (c) 2026
TSWoW WebClient contributors"; see `docs/PORTING.md`), and that notice applies to them. They stay
until the WebAssembly can be rebuilt from new sources (it needs wasi-sdk 34.0).

The other files that came from that project were replaced by new implementations on 1 Dec 2026:
`src/net/Sha1.ts`, `Srp6.ts`, `AuthProtocol.ts`, `PacketReader.ts`, `PacketWriter.ts`,
`ByteStream.ts`, `WorldConnection.ts`, the handshake, character list and reader of
`WorldSession.ts`, `src/lua/LuaWasm.ts` and `src/locale/ClientLocale.ts`.

## Facts first read in other projects

`src/data/LightTables.ts`, `src/world/ObjectMovement.ts`, `src/world3d/Adt.ts` and
`src/world3d/Wmo.ts` once cited Kelsidavis/WoWee for facts about the client (light coordinates and
bands, packed spline points, the ADT layout, the placement matrix). Each fact was confirmed in Wow.exe
build 12340 on 1 Dec 2026, and the files now cite the Wow.exe address instead; no WoWee code is in
this repository.

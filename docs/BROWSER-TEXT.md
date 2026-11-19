# Browser-only text

Text the player can see that has no source in the client's files or the server's answers. It is
English (owner decision, [SPEC-M1.md §2](SPEC-M1.md)). Keep this list short; anything the client has
words for must use the client's words instead.

| Where | Text | Why the client has no words for it |
| --- | --- | --- |
| `index.html` locale chooser | `enGB`, `deDE` | Locale codes, shown before any client file is loaded (the language decides which files to load). |
| `index.html` language switch | `enGB`, `deDE` | The switch on the glue screens and, in the world, while the game menu is open (owner decision 19 Nov 2026). The 3.3.5a client has no language choice of its own: the launcher picks the locale. |
| `src/browser/main.ts` | `Loading…` | Shown while the gateway delivers the client's files, before the client's interface exists: at start, on the way out of the world back to the glue screens, and during a language switch. Entering the world shows the client's own loading screen instead (`src/browser/LoadingScreen.ts`: the map's art, the bar and a tip from GameTips.dbc). |
| `src/browser/main.ts` | `Could not start: <reason>` | The page failed before the client's interface could run (gateway unreachable, WebGL missing). |
| `src/gateway/SessionProxy.ts` close reasons | `authserver unreachable`, `worldserver unreachable`, `… connection failed`, `… closed the connection` | Diagnostics in the WebSocket close reason, never shown to the player: `src/glue/GlueSession.ts` turns the close code into the client's own string (`RESPONSE_FAILED_TO_CONNECT`, `RESPONSE_DISCONNECTED`). |

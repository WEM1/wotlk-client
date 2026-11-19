# Browser-only text

Text the player can see that has no source in the client's files or the server's answers. It is
English (owner decision, [SPEC-M1.md §2](SPEC-M1.md)). Keep this list short; anything the client has
words for must use the client's words instead.

| Where | Text | Why the client has no words for it |
| --- | --- | --- |
| `index.html` locale chooser | `enGB`, `deDE` | Locale codes, shown before any client file is loaded (the language decides which files to load). |
| `src/browser/main.ts` | `Loading…` | Shown while the gateway delivers the client's files, before the client's interface exists: at start, and between GlueXML and FrameXML when entering the world (the native client shows a loading screen there, which comes with Milestone 2's world). |
| `src/browser/main.ts` | `Could not start: <reason>` | The page failed before the client's interface could run (gateway unreachable, WebGL missing). |
| `src/gateway/SessionProxy.ts` close reasons | `authserver unreachable`, `worldserver unreachable`, `… connection failed`, `… closed the connection` | Diagnostics in the WebSocket close reason, never shown to the player: `src/glue/GlueSession.ts` turns the close code into the client's own string (`RESPONSE_FAILED_TO_CONNECT`, `RESPONSE_DISCONNECTED`). |

# Browser-only text

Text the player can see that has no source in the client's files or the server's answers. It is
English (owner decision, [SPEC-M1.md §2](SPEC-M1.md)). Keep this list short; anything the client has
words for must use the client's words instead.

| Where | Text | Why the client has no words for it |
| --- | --- | --- |
| `index.html` locale chooser | `enGB`, `deDE` | Locale codes, shown before any client file is loaded (the language decides which files to load). |
| `src/browser/main.ts` | `Loading…` | Shown while the gateway delivers the client's files, before the client's interface exists. |
| `src/browser/main.ts` | `Could not start: <reason>` | The page failed before the client's interface could run (gateway unreachable, WebGL missing). |
| `src/gateway/SessionProxy.ts` close reasons | `authserver unreachable`, `worldserver unreachable`, `… connection failed`, `… closed the connection` | Gateway connection states; the client's own dialogs replace them once the login is wired (they are not shown to the player yet). |

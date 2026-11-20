import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * The tactics editor's store (src/browser/PlaybookEditor.ts), dev server only: GET and POST
 * /__playbook/<boss> read and write server/playbooks/<boss>.json, which the training module's bots
 * follow. Boss names are lower-case letters, digits and dashes.
 */
function playbooks(): Plugin {
  const folder = resolve(import.meta.dirname, "server/playbooks");
  return {
    name: "wotlk-web-playbooks",
    configureServer(server) {
      server.middlewares.use("/__playbook/", (request, response) => {
        const name = (request.url ?? "").replace(/^\//, "").split("?")[0] ?? "";
        if (!/^[a-z0-9-]+$/.test(name)) { response.statusCode = 400; response.end("bad name"); return; }
        const file = resolve(folder, `${name}.json`);
        if (request.method === "GET") {
          readFile(file, "utf8").then((text) => { response.setHeader("content-type", "application/json"); response.end(text); },
            () => { response.statusCode = 404; response.end("no playbook"); });
          return;
        }
        if (request.method !== "POST") { response.statusCode = 405; response.end(); return; }
        let body = "";
        request.on("data", (chunk) => { body += chunk; if (body.length > 1_000_000) request.destroy(); });
        request.on("end", () => {
          try {
            const parsed = JSON.parse(body) as { boss?: string; phases?: unknown };
            if (parsed.boss !== name || !Array.isArray(parsed.phases)) throw new Error("not a playbook for this boss");
            writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`).then(() => response.end("ok"), (error: unknown) => { response.statusCode = 500; response.end(String(error)); });
          } catch (error) {
            response.statusCode = 400;
            response.end(String(error));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [playbooks()],
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
  preview: { host: "127.0.0.1", port: 5174, strictPort: true },
  build: { target: "es2022" },
  // Lua (lua51.wasm) is instantiated with a top-level await.
  esbuild: { target: "es2022" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
});

interface ImportMetaEnv {
  /** The gateway the page talks to, e.g. http://127.0.0.1:8092 (.env). */
  readonly VITE_GATEWAY_ORIGIN?: string;
  /** True under the Vite dev server, false in a build (Vite sets it). */
  readonly DEV: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

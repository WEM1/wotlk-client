// WebSocket close codes the gateway's session proxy uses, shared by the gateway and the browser so
// the browser can tell "never reached the server" from "the server went away" without reading the
// close reason (which is English diagnostics, docs/BROWSER-TEXT.md).

/** The authserver or worldserver could not be reached (4000–4999 is the application range). */
export const CLOSE_BACKEND_UNREACHABLE = 4001;
/** The TCP connection to the server failed after it was open. */
export const CLOSE_BACKEND_FAILED = 1011;
/** The server closed the TCP connection. */
export const CLOSE_BACKEND_CLOSED = 1001;

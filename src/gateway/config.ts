// Gateway settings: `.env` in the repository root, with the caller's environment taking precedence.
// Every setting is required; there are no silent defaults (see .env.example).

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface GatewayConfig {
  readonly clientDirectory: string;
  readonly host: string;
  readonly port: number;
  readonly allowedOrigins: readonly string[];
  readonly auth: { readonly host: string; readonly port: number };
  readonly world: { readonly host: string; readonly port: number };
}

/** `KEY=value` lines; `#` comments and blank lines ignored. No interpolation, no quoting rules. */
export function parseEnvFile(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) continue;
    values.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim());
  }
  return values;
}

export function loadGatewayConfig(
  environment: NodeJS.ProcessEnv = process.env,
  envFile: string = resolve(import.meta.dirname, "../../.env"),
): GatewayConfig {
  const file = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, "utf8")) : new Map<string, string>();
  const get = (name: string): string => {
    const value = environment[name] ?? file.get(name);
    if (value === undefined || value === "") throw new Error(`${name} is not set (see .env.example)`);
    return value;
  };
  const port = (name: string): number => {
    const value = Number(get(name));
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port number`);
    return value;
  };
  return {
    clientDirectory: get("CLIENT_DIR"),
    host: get("GATEWAY_HOST"),
    port: port("GATEWAY_PORT"),
    allowedOrigins: get("ALLOWED_ORIGINS").split(",").map((origin) => origin.trim()).filter(Boolean),
    auth: { host: get("AUTH_HOST"), port: port("AUTH_PORT") },
    world: { host: get("WORLD_HOST"), port: port("WORLD_PORT") },
  };
}

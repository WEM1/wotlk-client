// Creates the AzerothCore account the automated browser checks log in with (SPEC-M1 §8, decision 4).
//
// The credentials are generated here and written only to `.env` (git-ignored) as TEST_ACCOUNT and
// TEST_PASSWORD; they are never printed. The account is inserted through the database container
// with the SRP6 salt and verifier AzerothCore stores (src/net/Srp6.ts).
//
// Usage: node tools/create-test-account.ts [--container wotlk-browser-ac-database] [--name WEBTEST] [--slot 2]
// --slot 2: a second account (TEST_ACCOUNT_2 / TEST_PASSWORD_2) for a second page, e.g. to group.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnvFile } from "../src/gateway/config.ts";
import { srpVerifier, uppercaseBasicLatin } from "../src/net/Srp6.ts";

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1]! : fallback;
}

const container = option("container", "wotlk-browser-ac-database");
const slot = option("slot", "1");
if (slot !== "1" && slot !== "2") throw new Error("--slot is 1 or 2");
const suffix = slot === "1" ? "" : `_${slot}`;
const name = uppercaseBasicLatin(option("name", slot === "1" ? "WEBTEST" : "WEBTEST2"));
if (!/^[A-Z0-9]{3,16}$/.test(name)) throw new Error("The account name must be 3-16 letters or digits");

const envFile = resolve(import.meta.dirname, "../.env");
const existing = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, "utf8")) : new Map<string, string>();
if (existing.has(`TEST_ACCOUNT${suffix}`) || existing.has(`TEST_PASSWORD${suffix}`)) {
  throw new Error(`.env already has TEST_ACCOUNT${suffix}/TEST_PASSWORD${suffix}; remove them first to create a new account`);
}

// Letters and digits only: the client upper-cases passwords, and AzerothCore limits them to 16.
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const password = [...randomBytes(16)].map((byte) => alphabet[byte % alphabet.length]).join("");
const salt = new Uint8Array(randomBytes(32));
const verifier = srpVerifier(name, password, salt);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex").toUpperCase();

const sql = [
  `INSERT INTO acore_auth.account (username, salt, verifier, expansion, email, reg_mail)`,
  `VALUES ('${name}', UNHEX('${hex(salt)}'), UNHEX('${hex(verifier)}'), 2, '', '');`,
  `SELECT id, username, expansion FROM acore_auth.account WHERE username = '${name}';`,
].join("\n");

// MYSQL_ROOT_PASSWORD stays inside the container's own environment.
const result = execFileSync("docker", ["exec", "-i", container, "sh", "-c", 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N 2>/dev/null'],
  { input: sql, encoding: "utf8" });
appendFileSync(envFile, `\n# Test account ${slot} for automated checks (tools/create-test-account.ts)\nTEST_ACCOUNT${suffix}=${name}\nTEST_PASSWORD${suffix}=${password}\n`);
console.log(`created account: ${result.trim()} (credentials written to .env)`);

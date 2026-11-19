import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { ClientFiles, validClientFilePath } from "../src/gateway/ClientFiles.ts";
import { createGatewayServer } from "../src/gateway/server.ts";
import { parseEnvFile } from "../src/gateway/config.ts";

const CLIENT_DIR = process.env["CLIENT_DIR"] ?? "F:/Wow/wow_second";
const withClient = { skip: existsSync(`${CLIENT_DIR}/Data`) ? false : `no client at ${CLIENT_DIR}` };
const ORIGIN = "http://127.0.0.1:5174";

test("only interface files, fonts, DBCs and the 3D world's files pass the path check", () => {
  assert.equal(validClientFilePath("World/Maps/Azeroth/Azeroth_32_48.adt"), "World\\Maps\\Azeroth\\Azeroth_32_48.adt");
  assert.equal(validClientFilePath("Creature/Wolf/Wolf.m2"), "Creature\\Wolf\\Wolf.m2");
  assert.equal(validClientFilePath("World/Generic/Human/Passive Doodads/Weapons&Armor/WallShield03.m2"),
    "World\\Generic\\Human\\Passive Doodads\\Weapons&Armor\\WallShield03.m2");
  assert.equal(validClientFilePath("Interface/FrameXML/GlobalStrings.lua"), "Interface\\FrameXML\\GlobalStrings.lua");
  assert.equal(validClientFilePath("Fonts\\FRIZQT__.TTF"), "Fonts\\FRIZQT__.TTF");
  assert.equal(validClientFilePath("DBFilesClient/ChrRaces.dbc"), "DBFilesClient\\ChrRaces.dbc");
  for (const bad of [null, "", "DBFilesClient\\x.lua", "Fonts\\x.blp", "Interface\\x.dbc", "Interface\\..\\WTF\\Config.wtf", "C:\\x.lua",
    "\\Interface\\x.lua", "Interface\\\\x.lua", "Interface/x.exe", "World\\Maps\\x.lua", "Sound\\x.wav", "Interface\\a<b.lua"]) {
    assert.equal(validClientFilePath(bad), undefined, String(bad));
  }
});

test("the env file parser reads KEY=value and ignores comments", () => {
  const values = parseEnvFile("# comment\nCLIENT_DIR=F:/Wow/x\n\nPORT = 8092\nbroken\n");
  assert.deepEqual([...values], [["CLIENT_DIR", "F:/Wow/x"], ["PORT", "8092"]]);
});

test("/v1/<locale>/file serves each locale's own interface files", withClient, async (t) => {
  const files = new ClientFiles(CLIENT_DIR);
  const server = createGatewayServer({ files, allowedOrigins: [ORIGIN], clientDirectory: CLIENT_DIR });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await files.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, origin: string | null = ORIGIN) =>
    fetch(`${base}${path}`, origin ? { headers: { origin } } : {});

  const de = await get("/v1/deDE/file?path=Interface/GlueXML/GlueStrings.lua");
  assert.equal(de.status, 200);
  assert.equal(de.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(await de.text(), /^QUIT = "Beenden";/m);
  const en = await get("/v1/enGB/file?path=Interface/GlueXML/GlueStrings.lua");
  assert.match(await en.text(), /^QUIT = "Quit";/m);

  const font = await get("/v1/deDE/file?path=Fonts/FRIZQT__.TTF");
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("content-type"), "font/ttf");

  const etag = de.headers.get("etag")!;
  const again = await fetch(`${base}/v1/deDE/file?path=Interface/GlueXML/GlueStrings.lua`,
    { headers: { origin: ORIGIN, "if-none-match": etag } });
  assert.equal(again.status, 304);

  for (const locale of ["ruRU", "esES", "esMX", "enUS", "x"]) {
    assert.equal((await get(`/v1/${locale}/file?path=Interface/GlueXML/GlueStrings.lua`)).status, 400, locale);
  }
  // The locale's DBCs carry its strings (deDE fills slot 3, see src/data/Dbc.ts).
  const races = await get("/v1/deDE/file?path=DBFilesClient/ChrRaces.dbc");
  assert.equal(races.status, 200);
  assert.ok(new TextDecoder().decode(await races.arrayBuffer()).includes("Blutelfe"));
  assert.equal((await get("/v1/deDE/file?path=DBFilesClient/Spell.lua")).status, 400);
  assert.equal((await get("/v1/deDE/file?path=Interface/FrameXML/NoSuchFile.lua")).status, 404);
  assert.equal((await get("/v1/deDE/file?path=Interface/GlueXML/GlueStrings.lua", "http://evil.test")).status, 403);
  assert.equal((await get("/v1/deDE/file?path=Interface/GlueXML/GlueStrings.lua", null)).status, 403);
  assert.equal((await get("/health", null)).status, 200);

  // The client's own Config.wtf, for the initial CVars.
  const config = await get("/v1/config");
  assert.equal(config.status, 200);
  assert.equal(typeof (await config.json() as Record<string, string>)["readTOS"], "string");
  assert.equal((await get("/v1/config", "http://evil.test")).status, 403);
});

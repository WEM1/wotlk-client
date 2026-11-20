// Chat packets, the engine's chat tables and the key bindings (src/world/Chat.ts, Bindings.ts,
// src/gateway/EngineTables.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readEngineTables } from "../src/gateway/EngineTables.ts";
import { ClientArchives } from "../src/gateway/ClientArchives.ts";
import { CHAT_MESSAGE_TYPES as T, OPCODES } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { Bindings, bindingKey } from "../src/world/Bindings.ts";
import { Chat, parseChatMessage } from "../src/world/Chat.ts";
import { CLIENT_DIR, withClient } from "./support/glue.ts";

const sized = (writer: PacketWriter, text: string) => writer.u32(new TextEncoder().encode(text).byteLength + 1).cString(text);

test("SMSG_MESSAGECHAT: a player's say, a creature's yell and a channel message", () => {
  const say = new PacketWriter().u8(T.CHAT_MSG_SAY).i32(7).u64(2n).u32(0).u64(0n);
  sized(say, "Grüße").u8(0x01);
  assert.deepEqual(parseChatMessage(say.toUint8Array(), false), {
    type: T.CHAT_MSG_SAY, language: 7, sender: 2n, senderName: undefined, channel: undefined, receiverName: undefined, text: "Grüße", tag: 0x01,
  });
  const yell = new PacketWriter().u8(T.CHAT_MSG_MONSTER_YELL).i32(0).u64(0xf130000000000001n).u32(0);
  sized(yell, "Marschall Dughan");
  yell.u64(0n);
  sized(yell, "Für die Allianz!").u8(0);
  const parsed = parseChatMessage(yell.toUint8Array(), false);
  assert.equal(parsed.senderName, "Marschall Dughan");
  assert.equal(parsed.text, "Für die Allianz!");
  const channel = new PacketWriter().u8(T.CHAT_MSG_CHANNEL).i32(7).u64(5n).u32(0).cString("Allgemein - Wald von Elwynn").u64(0n);
  sized(channel, "Hallo").u8(0);
  assert.equal(parseChatMessage(channel.toUint8Array(), false).channel, "Allgemein - Wald von Elwynn");
});

test("Wow.exe's chat tables: default colors and the first window's groups", withClient, () => {
  const tables = readEngineTables(readFileSync(`${CLIENT_DIR}/Wow.exe`));
  const color = (name: string) => tables.chatTypes.find((type) => type.name === name);
  assert.deepEqual(color("SAY"), { name: "SAY", r: 1, g: 1, b: 1 });
  assert.deepEqual(color("YELL"), { name: "YELL", r: 1, g: 64 / 255, b: 64 / 255 });
  assert.deepEqual(color("SYSTEM"), { name: "SYSTEM", r: 1, g: 1, b: 0 });
  assert.equal(tables.chatTypes.length, 62);
  const groups = tables.chatGroups.filter((group) => group.inFirstWindow).map((group) => group.name);
  assert.ok(["SYSTEM", "SAY", "YELL", "WHISPER", "GUILD", "LOOT"].every((name) => groups.includes(name)));
  assert.ok(!groups.includes("TARGETICONS"));
});

test("the client's default bindings and Bindings.xml commands", withClient, async () => {
  const chain = await ClientArchives.open(CLIENT_DIR, "deDE");
  const ui = createInterface();
  try {
    const decode = (path: string) => new TextDecoder().decode(chain.read(path)!);
    const bindings = new Bindings(ui.runtime, decode("Interface\\FrameXML\\Bindings.xml"), decode("WTF\\DefaultBindings.wtf"));
    assert.deepEqual(bindings.keysOf("OPENCHAT"), ["ENTER"]);
    assert.deepEqual(bindings.keysOf("MOVEFORWARD"), ["W", "UP"]);
    // A binding runs its Bindings.xml body.
    ui.runtime.lua.run("function ChatFrame_OpenChat(text) opened = text end", "=test");
    assert.equal(bindings.press("ENTER", true), true);
    ui.runtime.lua.getGlobal("opened");
    assert.equal(ui.runtime.lua.toString(-1), "");
    assert.equal(bindings.press("CTRL-ALT-SHIFT-F12", true), false);
  } finally {
    ui.runtime.close();
    chain.close();
  }
});

test("key names: modifiers in the client's order, characters of the layout as typed", () => {
  const key = (init: Partial<KeyboardEvent>) => bindingKey({ altKey: false, ctrlKey: false, shiftKey: false, ...init } as KeyboardEvent);
  assert.equal(key({ code: "KeyW", key: "w" }), "W");
  assert.equal(key({ code: "Digit1", key: "!", shiftKey: true }), "!");
  assert.equal(key({ code: "Digit1", key: "1", ctrlKey: true, shiftKey: true }), "CTRL-SHIFT-1");
  // German layout: "/" is Shift+7 and binds as "/".
  assert.equal(key({ code: "Digit7", key: "/", shiftKey: true }), "/");
  assert.equal(key({ code: "Enter", key: "Enter" }), "ENTER");
  assert.equal(key({ code: "ShiftLeft", key: "Shift", shiftKey: true }), undefined);
});

test("add-on messages (LANG_ADDON): CHAT_MSG_ADDON with prefix, text, channel and sender, nothing in the chat", () => {
  const handlers = new Map<number, (packet: { opcode: number; payload: Uint8Array }) => void>();
  const port = { on: (opcode: number, handler: (packet: { opcode: number; payload: Uint8Array }) => void) => { handlers.set(opcode, handler); return () => {}; }, send: () => {}, waitFor: () => Promise.reject(new Error("no")) };
  const events: [string, unknown[]][] = [];
  const heard: string[][] = [];
  new Chat({
    session: port as never, player: { guid: 2n, name: "Webtest" }, languageName: () => undefined,
    emit: (event, ...args) => { events.push([event, args]); },
    addon: (prefix, text, channel, sender) => { heard.push([prefix, text, channel, sender]); },
  });
  const whisper = new PacketWriter().u8(T.CHAT_MSG_WHISPER).i32(-1).u64(2n).u32(0).u64(2n);
  sized(whisper, "WTRAIN\tstate storm 1").u8(0);
  handlers.get(OPCODES.SMSG_MESSAGECHAT)!({ opcode: OPCODES.SMSG_MESSAGECHAT, payload: whisper.toUint8Array() });
  assert.deepEqual(heard, [["WTRAIN", "state storm 1", "WHISPER", "Webtest"]]);
  assert.deepEqual(events, [["CHAT_MSG_ADDON", ["WTRAIN", "state storm 1", "WHISPER", "Webtest"]]]);
});

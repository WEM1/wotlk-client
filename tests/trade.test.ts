// Trading (src/world/Trade.ts, src/world/TradeApi.ts) with the packets as Wow.exe 12340 reads and
// writes them (Trade_C.cpp 0x703c10-0x704910) and AzerothCore answers.
import assert from "node:assert/strict";
import test from "node:test";
import { ITEM_FIELDS as I, OBJECT_FIELDS as O, OPCODES, UNIT_FIELDS as F } from "../src/generated/protocol.ts";
import { PacketWriter } from "../src/net/PacketWriter.ts";
import type { WorldPacket } from "../src/net/WorldConnection.ts";
import { createInterface } from "../src/ui/Interface.ts";
import { Inventory, INVENTORY } from "../src/world/Inventory.ts";
import { ItemCursor } from "../src/world/ItemCursor.ts";
import { Trade, TRADE_MESSAGE, type TradeHost } from "../src/world/Trade.ts";
import { installTradeApi } from "../src/world/TradeApi.ts";
import { WorldState, playerFromCharacter } from "../src/world/WorldState.ts";

const OTHER = 0x0000000000000009n;

function setup(overrides: Partial<TradeHost> = {}) {
  const handlers = new Map<number, (packet: WorldPacket) => void>();
  const sent: [number, number[]][] = [];
  const events: string[] = [];
  const messages: string[] = [];
  let npc: bigint | undefined;
  let now = 5000;
  const cvars: Record<string, string> = { BlockTrades: "0" };
  const trade = new Trade({
    session: { on: (opcode: number, handler: (packet: WorldPacket) => void) => { handlers.set(opcode, handler); return () => {}; }, send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); } },
    emit: (event, ...args) => events.push([event, ...args.map((arg) => (arg === undefined ? "nil" : arg))].join(" ")),
    message: (index, ...args) => messages.push([index.toString(16), ...args].join(" ")),
    text: (name) => `<${name}>`,
    setNpc: (guid) => { npc = guid; },
    whenNamed: (_guid, then) => then("Webzwei"),
    playerInSight: (guid) => guid === OTHER,
    dead: () => false,
    money: () => 10000,
    cvar: (name) => cvars[name],
    lockChanged: (location) => events.push(`ITEM_LOCK_CHANGED ${"inventory" in location ? location.inventory : `${location.bag} ${location.slot}`}`),
    now: () => now,
    ...overrides,
  });
  const receive = (opcode: number, writer: PacketWriter) => handlers.get(opcode)!({ opcode, payload: writer.toUint8Array() });
  const status = (value: number, more?: (w: PacketWriter) => void) => { const w = new PacketWriter().u32(value); more?.(w); receive(OPCODES.SMSG_TRADE_STATUS, w); };
  return { trade, sent, events, messages, receive, status, cvars, npc: () => npc, advance: (ms: number) => { now += ms; } };
}

/** SMSG_TRADE_STATUS_EXTENDED as 0x704680 reads it. */
function extended(side: number, id: number, answers: number, revision: number, money: number, items: { slot: number; entry: number; count: number; enchant?: number; gems?: number[]; random?: number }[]) {
  const w = new PacketWriter().u8(side).u32(id).u32(answers).u32(revision).u32(money).u32(0);
  for (const item of items) {
    w.u8(item.slot).u32(item.entry).u32(1234).u32(item.count).u32(0).u64(0n).u32(item.enchant ?? 0);
    for (const gem of item.gems ?? [0, 0, 0]) w.u32(gem);
    w.u64(0n).u32(0).u32(0).u32(item.random ?? 0).u32(0).u32(40).u32(35);
  }
  return w;
}

test("trade: asking, the window, an item in, the other side's update, both accept, complete", () => {
  const { trade, sent, events, messages, receive, status, npc } = setup();
  trade.initiate(OTHER);
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_INITIATE_TRADE, [9, 0, 0, 0, 0, 0, 0, 0]]);
  assert.deepEqual(messages, [`${TRADE_MESSAGE.INITIATE_TRADE_S.toString(16)} Webzwei`]);
  // A second request while this one stands: ERR_ALREADY_TRADING, nothing sent.
  trade.initiate(OTHER);
  assert.equal(messages.at(-1), TRADE_MESSAGE.ALREADY_TRADING.toString(16));
  assert.equal(sent.length, 0);

  status(2, (w) => w.u32(77));
  assert.equal(trade.open, true);
  assert.equal(npc(), OTHER, "the other player is the NPC unit");
  assert.deepEqual(events.splice(0), ["TRADE_SHOW"]);

  // The hearthstone from the backpack's first slot into trade slot 1.
  trade.setItem(0, { guid: 0x10n, location: { bag: 0, slot: 1 } }, [255, INVENTORY.backpack]);
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_SET_TRADE_ITEM, [0, 255, INVENTORY.backpack]]);
  assert.deepEqual(events.splice(0), ["TRADE_PLAYER_ITEM_CHANGED 1"]);
  assert.equal(trade.holds({ bag: 0, slot: 1 }), true);
  assert.equal(trade.setMoney(20000), false, "more than the player has is not offered");
  assert.equal(trade.setMoney(250), true);
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_SET_TRADE_GOLD, [250, 0, 0, 0]]);

  // The other side: linen in slot 3 and 5 silver. A stale update of the player's own side (it answers
  // change 1 of 3) is dropped.
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(1, 77, 1, 4, 500, [{ slot: 2, entry: 2589, count: 20, gems: [3, 4, 5], random: 7 }]));
  // The money the player offered shows with the next update (0x586dc0 compares 0xca0b74, set on sending).
  assert.deepEqual(events.splice(0), ["TRADE_TARGET_ITEM_CHANGED 3", "PLAYER_TRADE_MONEY", "PLAYER_MONEY", "TRADE_MONEY_CHANGED"]);
  assert.deepEqual([trade.sides[1][2]?.entry, trade.sides[1][2]?.count, trade.sides[1][2]?.gems, trade.sides[1][2]?.randomProperty, trade.sides[1][2]?.durability], [2589, 20, [3, 4, 5], 7, 35]);
  assert.equal(trade.money[1], 500);
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(0, 77, 1, 1, 0, []));
  assert.deepEqual(events, [], "the stale update changes nothing");
  assert.equal(trade.money[0], 250);
  // The same update again changes nothing either.
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(1, 77, 1, 4, 500, [{ slot: 2, entry: 2589, count: 20, gems: [3, 4, 5], random: 7 }]));
  assert.deepEqual(events, []);

  trade.accept();
  assert.deepEqual(events.splice(0), ["TRADE_ACCEPT_UPDATE 1 0"]);
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_ACCEPT_TRADE, [4, 0, 0, 0]], "the other side's last revision");
  trade.accept();
  assert.equal(sent.length, 0, "accepting twice sends once");
  status(4);
  assert.deepEqual(events.splice(0), ["TRADE_ACCEPT_UPDATE 1 1"]);
  status(8);
  assert.deepEqual(events.splice(0), ["ITEM_LOCK_CHANGED 0 1", "TRADE_CLOSED"]);
  assert.equal(messages.at(-1), TRADE_MESSAGE.TRADE_COMPLETE.toString(16));
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_CANCEL_TRADE, []], "0x5870a0 sends CMSG_CANCEL_TRADE on closing");
  assert.equal(trade.open, false);
  assert.equal(trade.holds({ bag: 0, slot: 1 }), false);
  assert.equal(npc(), undefined);
  assert.equal(trade.partner, 0n, "a new trade may be asked for");
});

test("trade: a change takes both accepts back; an update of another trade is cancelled; the server empties a slot", () => {
  const { trade, sent, events, receive, status } = setup();
  status(1, (w) => w.u64(OTHER));
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_BEGIN_TRADE, []], "a request is answered at once (no TRADE_REQUEST)");
  status(2, (w) => w.u32(3));
  events.length = 0;
  trade.setItem(1, { guid: 0x11n, location: { bag: 0, slot: 3 } }, [255, INVENTORY.backpack + 2]);
  sent.length = 0;
  trade.accept();
  status(4);
  events.length = 0;
  sent.length = 0;
  // The other player puts an item in: both accepts end (0x586930), the player's with CMSG_UNACCEPT_TRADE.
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(1, 3, 1, 2, 0, [{ slot: 0, entry: 118, count: 5 }]));
  assert.deepEqual(events.splice(0), ["TRADE_ACCEPT_UPDATE 0 1", "TRADE_ACCEPT_UPDATE 0 0", "TRADE_TARGET_ITEM_CHANGED 1"]);
  assert.deepEqual(sent.shift(), [OPCODES.CMSG_UNACCEPT_TRADE, []]);
  // The player's own side without slot 2: the server dropped it; it unlocks.
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(0, 3, 2, 2, 0, [{ slot: 1, entry: 118, count: 5 }]));
  events.length = 0;
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(0, 3, 2, 3, 0, []));
  assert.deepEqual(events.splice(0), ["ITEM_LOCK_CHANGED 0 3", "TRADE_PLAYER_ITEM_CHANGED 2"]);
  // An update with another trade's id: CMSG_CANCEL_TRADE.
  receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(1, 99, 1, 2, 0, []));
  assert.deepEqual(sent.at(-1), [OPCODES.CMSG_CANCEL_TRADE, []]);
  // Cancelled: TRADE_REQUEST_CANCEL, closed, ERR_TRADE_CANCELLED.
  status(3);
  assert.deepEqual(events.splice(0), ["PLAYER_MONEY", "TRADE_REQUEST_CANCEL", "TRADE_CLOSED"]);
});

test("trade: requests answered busy, a blocked player, status messages, a failed trade's red line", () => {
  const blocked = setup();
  blocked.cvars["BlockTrades"] = "1";
  blocked.status(1, (w) => w.u64(OTHER));
  assert.deepEqual(blocked.sent.splice(0), [[OPCODES.CMSG_BUSY_TRADE, []]]);
  assert.deepEqual(blocked.messages, [`${TRADE_MESSAGE.TRADE_BLOCKED_S.toString(16)} Webzwei`]);

  const dead = setup({ dead: () => true });
  dead.status(1, (w) => w.u64(OTHER));
  assert.deepEqual(dead.sent, [[OPCODES.CMSG_BUSY_TRADE, []]]);

  const unseen = setup();
  unseen.status(1, (w) => w.u64(0x77n));
  assert.deepEqual(unseen.sent, [], "an asker out of sight gets no answer (0x5873e0 needs its object)");

  const asking = setup();
  asking.trade.initiate(OTHER);
  asking.status(1, (w) => w.u64(0x55n));
  assert.deepEqual(asking.sent.at(-1), [OPCODES.CMSG_BUSY_TRADE, []], "asked while asking: busy");
  asking.status(0);
  assert.equal(asking.messages.at(-1), `${TRADE_MESSAGE.PLAYER_BUSY_S.toString(16)} Webzwei`);
  // One request a second.
  asking.trade.initiate(OTHER);
  assert.equal(asking.sent.filter(([opcode]) => opcode === OPCODES.CMSG_INITIATE_TRADE).length, 1);
  asking.advance(1000);
  asking.trade.initiate(OTHER);
  assert.equal(asking.sent.filter(([opcode]) => opcode === OPCODES.CMSG_INITIATE_TRADE).length, 2);

  const far = setup();
  far.status(10);
  far.status(18);
  assert.deepEqual(far.messages, [TRADE_MESSAGE.TRADE_TOO_FAR.toString(16), TRADE_MESSAGE.TRADE_TARGET_DEAD.toString(16)]);

  const full = setup();
  full.status(2, (w) => w.u32(1));
  full.events.length = 0;
  full.status(12, (w) => w.u32(4).u8(0).u32(0));
  assert.deepEqual(full.events, ["UI_ERROR_MESSAGE <ERR_TRADE_TARGET_BAG_FULL>", "TRADE_CLOSED"]);
});

test("trade functions: InitiateTrade checks, ClickTradeButton with the cursor and bag locks, item info, links, money, AcceptTrade", () => {
  const ui = createInterface();
  try {
    const { runtime } = ui;
    const state = new WorldState(playerFromCharacter({ guid: 2n, name: "Webtest", race: 1, classId: 1, gender: 0, level: 10, zone: 12, map: 0 }));
    const put = (slot: number, guid: bigint) => {
      state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2, Number(guid & 0xffffffffn));
      state.player.fields.set(F.PLAYER_FIELD_INV_SLOT_HEAD + slot * 2 + 1, Number(guid >> 32n));
    };
    const item = (guid: bigint, entry: number, count = 1, flags = 0) =>
      state.items.set(guid, new Map([[O.OBJECT_FIELD_ENTRY, entry], [I.ITEM_FIELD_STACK_COUNT, count], [I.ITEM_FIELD_FLAGS, flags], [O.OBJECT_FIELD_TYPE, 0x3]]));
    item(0x10n, 2589, 20); put(INVENTORY.backpack, 0x10n);
    item(0x11n, 6948, 1, 0x1); put(INVENTORY.backpack + 1, 0x11n);
    item(0x12n, 118, 5); put(INVENTORY.backpack + 2, 0x12n);
    const inventory = new Inventory(state);
    const { trade, sent, events, messages, status, receive } = setup();
    const cursor = new ItemCursor({ session: { send: (opcode: number, payload: Uint8Array) => { sent.push([opcode, [...payload]]); } }, inventory,
      emit: (event, ...args) => events.push([event, ...args].join(" ")), lockedElsewhere: (location) => trade.holds(location) });
    const templates: Record<number, object> = {
      2589: { entry: 2589, name: "Leinenstoff", quality: 1, bonding: 0 },
      6948: { entry: 6948, name: "Ruhestein", quality: 1, bonding: 1 },
      118: { entry: 118, name: "Schwacher Heiltrank", quality: 1, bonding: 0 },
    };
    const heldEntry = (): number | undefined => cursor.held?.item.entry;
    let friendly = true;
    installTradeApi(runtime, {
      trade, cursor, inventory, cache: { get: (entry: number) => templates[entry], load: async (entry: number) => templates[entry] } as never,
      guidOf: (token) => ({ player: 2n, target: OTHER, npc: OTHER } as Record<string, bigint>)[token.toLowerCase()],
      playerGuid: () => 2n, playerLevel: () => 10, playerInSight: (guid) => guid === OTHER, dead: () => false,
      sameSide: () => friendly, icon: (entry) => (entry === 2589 ? "Interface\\Icons\\INV_Fabric_Linen_01" : undefined), spellName: () => undefined,
    });
    const run = (code: string) => {
      runtime.lua.run(`RESULT = table.concat({ ${code} }, "|")`, "=test");
      runtime.lua.getGlobal("RESULT");
      const value = runtime.lua.toString(-1);
      runtime.lua.pop(1);
      return value;
    };

    runtime.lua.run("InitiateTrade('player')", "=test");
    assert.equal(messages.at(-1), TRADE_MESSAGE.TRADE_SELF.toString(16));
    friendly = false;
    runtime.lua.run("InitiateTrade('target')", "=test");
    assert.equal(messages.at(-1), TRADE_MESSAGE.PLAYER_WRONG_FACTION.toString(16));
    friendly = true;
    runtime.lua.run("InitiateTrade('target')", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_INITIATE_TRADE, [9, 0, 0, 0, 0, 0, 0, 0]]]);
    assert.throws(() => runtime.lua.run("InitiateTrade()", "=test"), /Usage: InitiateTrade\("unit"\)/);
    status(2, (w) => w.u32(5));
    events.length = 0;

    // The linen: picked up, put into slot 1. It stays locked in its bag slot; the cursor is empty.
    cursor.pickup({ bag: 0, slot: 1 });
    runtime.lua.run("ClickTradeButton(1)", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_SET_TRADE_ITEM, [0, 255, INVENTORY.backpack]]]);
    assert.equal(cursor.held, undefined);
    assert.equal(cursor.isLocked({ bag: 0, slot: 1 }), true, "locked while in the trade");
    assert.deepEqual(events.splice(0), ["ITEM_LOCK_CHANGED 0 1", "CURSOR_UPDATE", "TRADE_PLAYER_ITEM_CHANGED 1", "ITEM_LOCK_CHANGED 0 1", "CURSOR_UPDATE"]);
    cursor.pickup({ bag: 0, slot: 1 });
    assert.equal(cursor.held, undefined, "an item in a trade slot cannot be picked up");
    assert.equal(run("GetTradePlayerItemInfo(1)"), "Leinenstoff|Interface\\Icons\\INV_Fabric_Linen_01|20|1");
    assert.equal(run("GetTradePlayerItemLink(1)"), "|cffffffff|Hitem:2589:0:0:0:0:0:0:0:10|h[Leinenstoff]|h|r");
    assert.equal(run("select('#', GetTradePlayerItemInfo(2)), (select(3, GetTradePlayerItemInfo(2)))"), "5|0");

    // The soulbound hearthstone is refused for slots 1-6 and stays on the cursor.
    cursor.pickup({ bag: 0, slot: 2 });
    runtime.lua.run("ClickTradeButton(2)", "=test");
    assert.equal(messages.at(-1), TRADE_MESSAGE.TRADE_BOUND_ITEM.toString(16));
    assert.equal(heldEntry(), 6948);
    cursor.clear();
    sent.length = 0;

    // The potions onto slot 1: the linen comes onto the cursor (unlocked from the trade, locked as held).
    cursor.pickup({ bag: 0, slot: 3 });
    runtime.lua.run("ClickTradeButton(1)", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_SET_TRADE_ITEM, [0, 255, INVENTORY.backpack + 2]]]);
    assert.equal(heldEntry(), 2589);
    assert.equal(trade.holds({ bag: 0, slot: 3 }), true);
    cursor.clear();
    // A right click empties the slot: CMSG_CLEAR_TRADE_ITEM, the potions unlock.
    events.length = 0;
    runtime.lua.run("ClickTradeButton(1, true)", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_CLEAR_TRADE_ITEM, [0]]]);
    assert.deepEqual(events.splice(0), ["TRADE_PLAYER_ITEM_CHANGED 1", "ITEM_LOCK_CHANGED 0 3"]);
    assert.equal(cursor.isLocked({ bag: 0, slot: 3 }), false);

    // The other side's item: info and link from the update.
    receive(OPCODES.SMSG_TRADE_STATUS_EXTENDED, extended(1, 5, 1, 2, 777, [{ slot: 0, entry: 118, count: 5, enchant: 4, gems: [1, 2, 3], random: 9 }]));
    assert.equal(run("GetTradeTargetItemInfo(1)"), "Schwacher Heiltrank|Interface\\Icons\\INV_Misc_QuestionMark|5|1|1");
    assert.equal(run("GetTradeTargetItemLink(1)"), "|cffffffff|Hitem:118:4:1:2:3:0:9:0:10|h[Schwacher Heiltrank]|h|r");
    assert.equal(run("select('#', GetTradeTargetItemInfo(2)), (select(3, GetTradeTargetItemInfo(2)))"), "6|0");

    // Money: offered, and the other's.
    runtime.lua.run("SetTradeMoney(1234.4)", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_SET_TRADE_GOLD, [0xd2, 0x04, 0, 0]]]);
    assert.equal(run("GetPlayerTradeMoney(), GetTargetTradeMoney()"), "1234|777");

    // AcceptTrade from an add-on's code needs a click (protected action 7).
    events.length = 0;
    runtime.lua.load("AcceptTrade()", "@Interface\\AddOns\\RaidLedger\\Core.lua"); runtime.lua.pcall(0, 0);
    assert.equal(trade.accepted, false);
    runtime.protectedActions.duringHardwareEvent(() => { runtime.lua.load("AcceptTrade()", "@Interface\\AddOns\\RaidLedger\\Core.lua"); runtime.lua.pcall(0, 0); });
    assert.equal(trade.accepted, true);
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_ACCEPT_TRADE, [2, 0, 0, 0]]]);
    runtime.lua.run("CancelTradeAccept()", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_UNACCEPT_TRADE, []]]);
    runtime.lua.run("CloseTrade()", "=test");
    assert.deepEqual(sent.splice(0), [[OPCODES.CMSG_CANCEL_TRADE, []]]);
    assert.equal(trade.open, false);
    assert.equal(run("GetPlayerTradeMoney()"), "0");
  } finally {
    ui.runtime.close();
  }
});

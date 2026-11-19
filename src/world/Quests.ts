// Talking to NPCs and quests: the gossip menu, the quest giver's panels (greeting, details,
// progress, reward), the quest log and its objectives, and the messages progress brings.
//
// Packet layouts (3.3.5a, as AzerothCore writes them; read orders as Onixaz/benilla-wotlk traced
// 12340's handlers, crates/benilla-protocol/src/messages/{gossip,quest}):
//   SMSG_GOSSIP_MESSAGE: NPC u64, menu u32, text u32, options u32 × (index u32, icon u8, coded u8,
//     box money u32, text, box text), quests u32 × (quest u32, icon u32, level i32, flags u32,
//     repeatable u8, title).
//   SMSG_NPC_TEXT_UPDATE: text u32 (high bit: unknown), 8 × (probability f32, male text, female
//     text, language u32, 3 × (delay u32, emote u32)).
//   SMSG_QUESTGIVER_QUEST_LIST: NPC u64, greeting, emote delay u32, emote u32, count u8 × (quest
//     u32, icon u32, level u32, flags u32, repeatable u8, title).
//   SMSG_QUESTGIVER_QUEST_DETAILS: NPC u64, sharer u64, quest u32, title, details, objectives, auto
//     u8, flags u32, suggested players u32, start cheat u8, choices u32 × (item, count, display),
//     rewards u32 × (…), money i32, xp u32, honor u32, honor multiplier f32, spell u32, spell cast
//     i32, title u32, talents u32, arena u32, no spillover u32, 5 factions, 5 values, 5 overrides,
//     emotes u32 × (emote u32, delay u32).
//   SMSG_QUESTGIVER_REQUEST_ITEMS: NPC u64, quest u32, title, text, emote delay u32, emote u32, close
//     on cancel u32, flags u32, suggested players u32, money u32, items u32 × (item, count, display),
//     4 × u32 all non-zero when the quest can be completed.
//   SMSG_QUESTGIVER_OFFER_REWARD: NPC u64, quest u32, title, text, auto finish u8, flags u32,
//     suggested players u32, emotes u32 × (delay, emote), choices, rewards, money i32, xp u32, honor
//     u32, honor multiplier f32, u32, spell u32, spell cast i32, title u32, talents u32, arena u32,
//     no spillover u32, reputation (15 × u32).
//   SMSG_QUEST_QUERY_RESPONSE: the quest's template (QuestTemplate below), for the quest log.
// The gossip icon names the option's type by the client's table at 0x00ACEF20 (read from Wow.exe:
// gossip, vendor, taxi, trainer, healer, binder, banker, petition, tabard, battlemaster,
// auctioneer; gossip past it). A gossip quest row is active (a turn-in) for icons 3 and 4
// (benilla-wotlk ui_quest row_is_active, after 0x58a5d0).
// The quest log is the player's PLAYER_QUEST_LOG fields: 25 slots of 5 fields (quest id, state,
// two fields of four 16-bit objective counts, time), grouped under the quest's zone or sort.

import { OPCODES, UNIT_FIELDS as F } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";

export const GOSSIP_TYPES = ["gossip", "vendor", "taxi", "trainer", "healer", "binder", "banker", "petition", "tabard", "battlemaster", "auctioneer"];
export const QUEST_LOG_SLOTS = 25;
const QUEST_LOG_STRIDE = 5;
/** QUEST_FLAGS_DAILY (0x1000). */
export const QUEST_FLAG_DAILY = 0x1000;

export interface GossipOption { index: number; type: string; text: string; coded: boolean; boxMoney: number; boxText: string }
export interface GossipQuest { questId: number; icon: number; level: number; flags: number; repeatable: boolean; title: string; active: boolean }
export interface QuestItem { item: number; count: number; display: number }

export interface QuestRewards {
  choices: QuestItem[];
  rewards: QuestItem[];
  money: number;
  xp: number;
  honor: number;
  spell: number;
  spellCast: number;
  title: number;
  talents: number;
  arena: number;
}

/** What the quest giver's panel shows. */
export type QuestPanel =
  | { kind: "greeting"; npc: bigint; text: string; quests: GossipQuest[] }
  | { kind: "detail"; npc: bigint; questId: number; title: string; text: string; objectives: string; flags: number; suggested: number; autoAccept: boolean; rewards: QuestRewards }
  | { kind: "progress"; npc: bigint; questId: number; title: string; text: string; flags: number; money: number; items: QuestItem[]; completable: boolean }
  | { kind: "reward"; npc: bigint; questId: number; title: string; text: string; flags: number; rewards: QuestRewards };

export interface QuestObjective { creatureOrObject: number; count: number; item: number; itemCount: number; text: string }

export interface QuestTemplate {
  id: number;
  level: number;
  zoneOrSort: number;
  type: number;
  suggested: number;
  flags: number;
  money: number;
  spell: number;
  title: string;
  objectives: string;
  details: string;
  endText: string;
  completedText: string;
  rewards: [number, number][];
  choices: [number, number][];
  required: [number, number][];
  kills: QuestObjective[];
}

export interface QuestLogEntry { slot: number; questId: number; state: number; counts: number[] }

export interface QuestsHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** The player's update fields (the quest log lives there). */
  playerFields(): ReadonlyMap<number, number>;
  /** The NPC's gender for its gossip text (0 male, 1 female). */
  npcGender(guid: bigint): number;
  /** The interacting NPC changed (UnitName("npc"), "questnpc"). */
  setNpc(guid: bigint | undefined): void;
  text(name: string): string | undefined;
  /** A name the objective names: a creature's, an item's (asked for when unknown). */
  creatureName(entry: number): string | undefined;
  itemName(entry: number): string | undefined;
  /** How many of an item the player carries. */
  itemCount(entry: number): number;
  log(message: string, error: unknown): void;
}

function readItems(reader: PacketReader): QuestItem[] {
  const count = reader.u32();
  const items: QuestItem[] = [];
  for (let i = 0; i < count; i++) items.push({ item: reader.u32(), count: reader.u32(), display: reader.u32() });
  return items;
}

function readRewardTail(reader: PacketReader, offer: boolean): Omit<QuestRewards, "choices" | "rewards"> {
  const money = reader.i32();
  const xp = reader.u32();
  const honor = reader.u32();
  reader.f32(); // honor multiplier
  if (offer) reader.u32();
  const spell = reader.u32();
  const spellCast = reader.i32();
  const title = reader.u32();
  const talents = reader.u32();
  const arena = reader.u32();
  reader.u32(); // reputation without spillover
  for (let i = 0; i < 15; i++) reader.u32(); // factions, values, overrides
  return { money, xp, honor, spell, spellCast, title, talents, arena };
}

function readQuestRows(reader: PacketReader, count: number, signedLevel: boolean): GossipQuest[] {
  const quests: GossipQuest[] = [];
  for (let i = 0; i < count; i++) {
    const questId = reader.u32();
    const icon = reader.u32();
    const level = signedLevel ? reader.i32() : reader.u32();
    const flags = reader.u32();
    const repeatable = reader.u8() !== 0;
    quests.push({ questId, icon, level, flags, repeatable, title: reader.cString(), active: icon === 3 || icon === 4 });
  }
  return quests;
}

export function parseQuestTemplate(payload: Uint8Array): QuestTemplate {
  const r = new PacketReader(payload);
  const id = r.u32();
  r.u32(); // method
  const level = r.i32();
  r.u32(); // min level
  const zoneOrSort = r.i32();
  const type = r.u32();
  const suggested = r.u32();
  for (let i = 0; i < 4; i++) r.u32(); // reputation objectives
  r.u32(); r.u32(); // next quest in chain, xp id
  const money = r.i32();
  r.u32(); // money at max level
  const spell = r.u32();
  r.i32(); r.u32(); r.f32(); r.u32(); // spell cast, honor, honor multiplier, source item
  const flags = r.u32();
  for (let i = 0; i < 5; i++) r.u32(); // title, players slain, talents, arena, no spillover
  const pairs = (n: number) => Array.from({ length: n }, () => [r.u32(), r.u32()] as [number, number]);
  const rewards = pairs(4);
  const choices = pairs(6);
  for (let i = 0; i < 15; i++) r.u32(); // reputation
  r.u32(); r.f32(); r.f32(); r.u32(); // point of interest
  const title = r.cString();
  const objectives = r.cString();
  const details = r.cString();
  const endText = r.cString();
  const completedText = r.cString();
  const kills = Array.from({ length: 4 }, () => ({ creatureOrObject: r.i32(), count: r.u32(), item: r.u32(), itemCount: r.u32(), text: "" }));
  const required = pairs(6);
  for (const kill of kills) kill.text = r.cString();
  return {
    id, level, zoneOrSort, type, suggested, flags, money, spell, title, objectives, details, endText, completedText,
    rewards: rewards.filter(([item]) => item > 0), choices: choices.filter(([item]) => item > 0), required: required.filter(([item]) => item > 0), kills,
  };
}

/** `%s`/`%d` in order or `%N$s`/`%N$d` by position. */
export function fill(format: string, ...args: (string | number)[]): string {
  let next = 0;
  return format.replace(/%(?:(\d)\$)?([sd])/g, (_whole, position: string | undefined) => String(args[position ? Number(position) - 1 : next++] ?? ""));
}

export class Quests {
  readonly #host: QuestsHost;
  /** The open gossip menu. */
  gossip: { npc: bigint; menu: number; textId: number; options: GossipOption[]; quests: GossipQuest[] } | undefined;
  readonly #npcTexts = new Map<number, string[][]>();
  /** The quest giver's panel being shown. */
  panel: QuestPanel | undefined;
  readonly #templates = new Map<number, QuestTemplate>();
  readonly #asked = new Set<number>();
  /** Quest givers' dialog status by GUID (SMSG_QUESTGIVER_STATUS): the marker over their heads. */
  readonly statuses = new Map<bigint, number>();
  /** Watched quests (the objective tracker) by quest id, with when a timed watch ends (performance.now()). */
  readonly watched = new Map<number, number>();
  /** The log as last seen: quest id → its objective counts and state, to tell what changed. */
  #seen = new Map<number, string>();
  /** Objective names asked for and not known yet: when one comes, the log is drawn again. */
  #missingNames = false;
  /** The quest log entry selected (SelectQuestLogEntry), a 1-based row. */
  selected = 0;
  readonly #collapsed = new Set<string>();

  constructor(host: QuestsHost) {
    this.#host = host;
    const { session } = host;
    const on = (opcode: number, handler: (reader: PacketReader) => void) => session.on(opcode, (packet) => {
      try { handler(new PacketReader(packet.payload)); } catch (error) { host.log("quest packet", error); }
    });
    on(OPCODES.SMSG_GOSSIP_MESSAGE, (r) => {
      const npc = r.u64();
      const menu = r.u32();
      const textId = r.u32();
      const count = r.u32();
      const options: GossipOption[] = [];
      for (let i = 0; i < count; i++) {
        const index = r.u32();
        const icon = r.u8();
        const coded = r.u8() !== 0;
        const boxMoney = r.u32();
        options.push({ index, type: GOSSIP_TYPES[icon] ?? "gossip", coded, boxMoney, text: r.cString(), boxText: r.cString() });
      }
      const quests = readQuestRows(r, r.u32(), true);
      this.panel = undefined;
      this.gossip = { npc, menu, textId, options, quests };
      host.setNpc(npc);
      // The text comes first, as the native client opens the menu once it has it.
      if (this.#npcTexts.has(textId)) host.emit("GOSSIP_SHOW");
      else session.send(OPCODES.CMSG_NPC_TEXT_QUERY, new PacketWriter().u32(textId).u64(npc).toUint8Array());
    });
    on(OPCODES.SMSG_NPC_TEXT_UPDATE, (r) => {
      const raw = r.u32();
      const textId = raw & 0x7fffffff;
      const blocks: string[][] = [];
      if (!(raw & 0x80000000)) {
        for (let i = 0; i < 8 && r.remaining >= 4; i++) {
          const probability = r.f32();
          const male = r.cString();
          const female = r.cString();
          r.u32();
          for (let e = 0; e < 6; e++) r.u32();
          if (probability > 0 || male || female) blocks.push([String(probability), male, female]);
        }
      }
      this.#npcTexts.set(textId, blocks);
      if (this.gossip?.textId === textId) host.emit("GOSSIP_SHOW");
    });
    on(OPCODES.SMSG_GOSSIP_COMPLETE, () => this.#closeGossip());
    on(OPCODES.SMSG_QUESTGIVER_QUEST_LIST, (r) => {
      const npc = r.u64();
      const text = r.cString();
      r.u32(); r.u32();
      const quests = readQuestRows(r, r.u8(), false);
      this.#show({ kind: "greeting", npc, text, quests }, "QUEST_GREETING");
    });
    on(OPCODES.SMSG_QUESTGIVER_QUEST_DETAILS, (r) => {
      const npc = r.u64();
      r.u64(); // sharer
      const questId = r.u32();
      const title = r.cString();
      const text = r.cString();
      const objectives = r.cString();
      const autoAccept = r.u8() !== 0;
      const flags = r.u32();
      const suggested = r.u32();
      r.u8();
      const choices = readItems(r);
      const rewards = readItems(r);
      this.#show({ kind: "detail", npc, questId, title, text, objectives, flags, suggested, autoAccept, rewards: { choices, rewards, ...readRewardTail(r, false) } }, "QUEST_DETAIL");
    });
    on(OPCODES.SMSG_QUESTGIVER_REQUEST_ITEMS, (r) => {
      const npc = r.u64();
      const questId = r.u32();
      const title = r.cString();
      const text = r.cString();
      r.u32(); r.u32(); r.u32();
      const flags = r.u32();
      r.u32();
      const money = r.u32();
      const items = readItems(r);
      let completable = true;
      for (let i = 0; i < 4; i++) completable &&= r.u32() !== 0;
      this.#show({ kind: "progress", npc, questId, title, text, flags, money, items, completable }, "QUEST_PROGRESS");
    });
    on(OPCODES.SMSG_QUESTGIVER_OFFER_REWARD, (r) => {
      const npc = r.u64();
      const questId = r.u32();
      const title = r.cString();
      const text = r.cString();
      r.u8();
      const flags = r.u32();
      r.u32();
      const emotes = r.u32();
      for (let i = 0; i < emotes; i++) { r.u32(); r.u32(); }
      const choices = readItems(r);
      const rewards = readItems(r);
      this.#show({ kind: "reward", npc, questId, title, text, flags, rewards: { choices, rewards, ...readRewardTail(r, true) } }, "QUEST_COMPLETE");
    });
    on(OPCODES.SMSG_QUESTGIVER_QUEST_COMPLETE, (r) => {
      const questId = r.u32();
      const xp = r.u32();
      const money = r.u32();
      const title = this.#templates.get(questId)?.title;
      const complete = host.text("ERR_QUEST_COMPLETE_S");
      if (title && complete) host.emit("CHAT_MSG_SYSTEM", fill(complete, title), "", "", "", "", "", 0, 0, "", 0, 0, "");
      const xpText = host.text("ERR_QUEST_REWARD_EXP_I");
      if (xp > 0 && xpText) host.emit("CHAT_MSG_SYSTEM", fill(xpText, xp), "", "", "", "", "", 0, 0, "", 0, 0, "");
      void money;
      this.closePanel();
    });
    on(OPCODES.SMSG_QUESTGIVER_QUEST_INVALID, (r) => {
      const reason = r.u32();
      const key = { 1: "ERR_QUEST_FAILED_LOW_LEVEL", 7: "ERR_QUEST_ALREADY_DONE", 13: "ERR_QUEST_ALREADY_ON", 4: "ERR_QUEST_LOG_FULL" }[reason];
      const message = key ? host.text(key) : undefined;
      if (message) host.emit("UI_ERROR_MESSAGE", message);
    });
    on(OPCODES.SMSG_QUEST_QUERY_RESPONSE, (r) => {
      const template = parseQuestTemplate(r.bytes(r.remaining));
      this.#templates.set(template.id, template);
      host.emit("QUEST_LOG_UPDATE");
    });
    // Quest givers' status (the marker over their heads): one, or all the server knows of in view.
    on(OPCODES.SMSG_QUESTGIVER_STATUS, (r) => { this.statuses.set(r.u64(), r.u8()); });
    on(OPCODES.SMSG_QUESTGIVER_STATUS_MULTIPLE, (r) => {
      const count = r.u32();
      for (let i = 0; i < count && r.remaining >= 9; i++) this.statuses.set(r.u64(), r.u8());
    });
    // Progress: a kill, an item, a finished quest (UI_INFO_MESSAGE as the client shows them).
    on(OPCODES.SMSG_QUESTUPDATE_ADD_KILL, (r) => {
      r.u32(); // quest
      const entry = r.u32();
      const count = r.u32();
      const required = r.u32();
      const format = host.text("ERR_QUEST_ADD_KILL_SII");
      const name = host.creatureName(entry & 0x7fffffff);
      if (format && name) host.emit("UI_INFO_MESSAGE", fill(format, name, count, required));
    });
    on(OPCODES.SMSG_QUESTUPDATE_ADD_ITEM, (r) => {
      const item = r.u32();
      const count = r.u32();
      void item; void count;
    });
    on(OPCODES.SMSG_QUESTUPDATE_COMPLETE, (r) => {
      const title = this.#templates.get(r.u32())?.title;
      const format = host.text("ERR_QUEST_OBJECTIVE_COMPLETE_S");
      if (title && format) host.emit("UI_INFO_MESSAGE", fill(format, title));
    });
  }

  /** CMSG_QUESTGIVER_STATUS_MULTIPLE_QUERY: every quest giver in view, as the client asks after a quest change. */
  queryStatuses(): void {
    this.#host.session.send(OPCODES.CMSG_QUESTGIVER_STATUS_MULTIPLE_QUERY, new Uint8Array(0));
  }

  // ------------------------------------------------------------------ talking to an NPC

  /** A right click on an NPC: its gossip (UNIT_NPC_FLAG_GOSSIP 0x1) or its quests (0x2). */
  talkTo(guid: bigint, npcFlags: number): void {
    const payload = new PacketWriter().u64(guid).toUint8Array();
    if (npcFlags & 0x1) this.#host.session.send(OPCODES.CMSG_GOSSIP_HELLO, payload);
    else if (npcFlags & 0x2) this.#host.session.send(OPCODES.CMSG_QUESTGIVER_HELLO, payload);
  }

  /** The gossip text the NPC says (one of its texts, by their probabilities). */
  gossipText(): string {
    const gossip = this.gossip;
    if (!gossip) return "";
    const blocks = this.#npcTexts.get(gossip.textId) ?? [];
    const female = this.#host.npcGender(gossip.npc) === 1;
    const total = blocks.reduce((sum, block) => sum + Number(block[0]), 0);
    let pick = Math.random() * total;
    const block = blocks.find((each) => (pick -= Number(each[0])) <= 0) ?? blocks[0];
    if (!block) return "";
    return (female ? block[2] || block[1] : block[1] || block[2]) ?? "";
  }

  selectGossipOption(index: number): void {
    const gossip = this.gossip;
    const option = gossip?.options[index - 1];
    if (!gossip || !option) return;
    this.#host.session.send(OPCODES.CMSG_GOSSIP_SELECT_OPTION, new PacketWriter().u64(gossip.npc).u32(gossip.menu).u32(option.index).toUint8Array());
  }

  /** A quest row of the gossip menu or the greeting: available ones are asked for, active ones turned in. */
  selectQuest(quest: GossipQuest | undefined, npc: bigint | undefined): void {
    if (!quest || npc === undefined) return;
    const writer = new PacketWriter().u64(npc).u32(quest.questId);
    if (quest.active || quest.icon === 0) this.#host.session.send(OPCODES.CMSG_QUESTGIVER_COMPLETE_QUEST, writer.toUint8Array());
    else this.#host.session.send(OPCODES.CMSG_QUESTGIVER_QUERY_QUEST, writer.u8(1).toUint8Array());
  }

  closeGossip(): void {
    this.#closeGossip();
  }

  #closeGossip(): void {
    if (!this.gossip) return;
    this.gossip = undefined;
    this.#host.emit("GOSSIP_CLOSED");
    if (!this.panel) this.#host.setNpc(undefined);
  }

  // ------------------------------------------------------------------ the quest giver's panel

  #show(panel: QuestPanel, event: string): void {
    if (this.gossip) { this.gossip = undefined; this.#host.emit("GOSSIP_CLOSED"); }
    this.panel = panel;
    this.#host.setNpc(panel.npc);
    this.#want([...("rewards" in panel ? [...panel.rewards.choices, ...panel.rewards.rewards] : []), ...(panel.kind === "progress" ? panel.items : [])].map((item) => item.item));
    if ("questId" in panel) this.template(panel.questId);
    this.#host.emit(event);
  }

  #want(items: number[]): void {
    for (const item of items) this.#host.itemName(item);
  }

  accept(): void {
    const panel = this.panel;
    if (panel?.kind !== "detail") return;
    this.#host.session.send(OPCODES.CMSG_QUESTGIVER_ACCEPT_QUEST, new PacketWriter().u64(panel.npc).u32(panel.questId).u32(0).toUint8Array());
    const format = this.#host.text("ERR_QUEST_ACCEPTED_S");
    if (format) this.#host.emit("CHAT_MSG_SYSTEM", fill(format, panel.title), "", "", "", "", "", 0, 0, "", 0, 0, "");
    this.closePanel();
  }

  /** CompleteQuest on the progress panel: asks for the reward panel. */
  complete(): void {
    const panel = this.panel;
    if (panel?.kind !== "progress") return;
    this.#host.session.send(OPCODES.CMSG_QUESTGIVER_REQUEST_REWARD, new PacketWriter().u64(panel.npc).u32(panel.questId).toUint8Array());
  }

  /** GetQuestReward(choice): takes the reward (the chosen item, 1-based, 0 without a choice). */
  chooseReward(choice: number): void {
    const panel = this.panel;
    if (panel?.kind !== "reward") return;
    this.#host.session.send(OPCODES.CMSG_QUESTGIVER_CHOOSE_REWARD, new PacketWriter().u64(panel.npc).u32(panel.questId).u32(Math.max(0, choice - 1)).toUint8Array());
  }

  /** DeclineQuest, CloseQuest: the panel closes (QUEST_FINISHED). */
  closePanel(): void {
    if (!this.panel) return;
    this.panel = undefined;
    this.#host.emit("QUEST_FINISHED");
    if (!this.gossip) this.#host.setNpc(undefined);
  }

  // ------------------------------------------------------------------ the quest log

  /** A quest's template (asked for once; QUEST_LOG_UPDATE when it arrives). */
  template(questId: number): QuestTemplate | undefined {
    const known = this.#templates.get(questId);
    if (!known && questId > 0 && !this.#asked.has(questId)) {
      this.#asked.add(questId);
      this.#host.session.send(OPCODES.CMSG_QUEST_QUERY, new PacketWriter().u32(questId).toUint8Array());
    }
    return known;
  }

  /** The quests in the player's log, by slot. */
  entries(): QuestLogEntry[] {
    const fields = this.#host.playerFields();
    const entries: QuestLogEntry[] = [];
    for (let slot = 0; slot < QUEST_LOG_SLOTS; slot++) {
      const base = F.PLAYER_QUEST_LOG_1_1 + slot * QUEST_LOG_STRIDE;
      const questId = fields.get(base) ?? 0;
      if (!questId) continue;
      const a = fields.get(base + 2) ?? 0;
      const b = fields.get(base + 3) ?? 0;
      entries.push({ slot, questId, state: fields.get(base + 1) ?? 0, counts: [a & 0xffff, a >>> 16, b & 0xffff, b >>> 16] });
    }
    return entries;
  }

  /**
   * The log's rows as the interface lists them: a header for each zone or sort, its quests under it
   * (none while collapsed). `header(zoneOrSort)` names a header.
   */
  rows(header: (zoneOrSort: number) => string): ({ header: string; collapsed: boolean } | { entry: QuestLogEntry; template: QuestTemplate | undefined })[] {
    const groups = new Map<string, { entry: QuestLogEntry; template: QuestTemplate | undefined }[]>();
    for (const entry of this.entries()) {
      const template = this.template(entry.questId);
      const name = template ? header(template.zoneOrSort) : "";
      groups.set(name, [...groups.get(name) ?? [], { entry, template }]);
    }
    const rows: ({ header: string; collapsed: boolean } | { entry: QuestLogEntry; template: QuestTemplate | undefined })[] = [];
    for (const [name, quests] of groups) {
      const collapsed = this.#collapsed.has(name);
      rows.push({ header: name, collapsed });
      if (!collapsed) rows.push(...quests);
    }
    return rows;
  }

  collapse(name: string, collapsed: boolean): void {
    if (collapsed) this.#collapsed.add(name);
    else this.#collapsed.delete(name);
    this.#host.emit("QUEST_LOG_UPDATE");
  }

  /**
   * The quest log fields changed: a quest that came in fires QUEST_ACCEPTED (its log row), one whose
   * objectives moved QUEST_WATCH_UPDATE (FrameXML watches it then), a gone one loses its watch;
   * UNIT_QUEST_LOG_CHANGED("player") for any change.
   */
  logChanged(): void {
    const now = new Map(this.entries().map((entry) => [entry.questId, `${entry.state}:${entry.counts.join(",")}`]));
    const first = this.#seen.size === 0 && !this.#initialized;
    this.#initialized = true;
    const rowOf = (questId: number) => this.rows(this.#header).findIndex((row) => "entry" in row && row.entry.questId === questId) + 1;
    let changed = false;
    for (const [questId, state] of now) {
      const before = this.#seen.get(questId);
      if (before === state) continue;
      changed = true;
      if (first) continue;
      if (before === undefined) this.#host.emit("QUEST_ACCEPTED", rowOf(questId));
      else this.#host.emit("QUEST_WATCH_UPDATE", rowOf(questId));
    }
    for (const questId of this.#seen.keys()) if (!now.has(questId)) { changed = true; this.watched.delete(questId); }
    this.#seen = now;
    if (changed) {
      this.#host.emit("UNIT_QUEST_LOG_CHANGED", "player");
      this.queryStatuses();
    }
  }

  #initialized = false;
  /** How the log's headers are named (set by the interface's API). */
  #header: (zoneOrSort: number) => string = () => "";
  set headerNames(names: (zoneOrSort: number) => string) { this.#header = names; }

  /** The watched quests in log order, timed watches that ran out dropped. */
  watches(now = performance.now()): number[] {
    for (const [questId, until] of this.watched) if (until > 0 && until < now) this.watched.delete(questId);
    return this.entries().map((entry) => entry.questId).filter((questId) => this.watched.has(questId));
  }

  /** A creature's or item's name arrived: the objective lines that waited for it can show it now. */
  namesArrived(): void {
    if (!this.#missingNames) return;
    this.#missingNames = false;
    this.#host.emit("QUEST_LOG_UPDATE");
  }

  /** An objective line of a quest in the log: text, type, finished (GetQuestLogLeaderBoard). */
  objectives(entry: QuestLogEntry, template: QuestTemplate): { text: string; type: string; done: boolean }[] {
    const host = this.#host;
    const lines: { text: string; type: string; done: boolean }[] = [];
    template.kills.forEach((kill, index) => {
      if (kill.creatureOrObject === 0 || kill.count === 0) return;
      const have = Math.min(entry.counts[index] ?? 0, kill.count);
      const creature = kill.creatureOrObject > 0;
      const name = kill.text || (creature ? host.creatureName(kill.creatureOrObject) : undefined) || "";
      if (!name) this.#missingNames = true;
      const format = host.text(creature && !kill.text ? "QUEST_MONSTERS_KILLED" : "QUEST_OBJECTS_FOUND") ?? "%s: %d/%d";
      lines.push({ text: fill(format, name, have, kill.count), type: creature ? "monster" : "object", done: have >= kill.count });
    });
    for (const [item, count] of template.required) {
      const have = Math.min(host.itemCount(item), count);
      if (!host.itemName(item)) this.#missingNames = true;
      lines.push({ text: fill(host.text("QUEST_ITEMS_NEEDED") ?? "%s: %d/%d", host.itemName(item) ?? "", have, count), type: "item", done: have >= count });
    }
    return lines;
  }
}

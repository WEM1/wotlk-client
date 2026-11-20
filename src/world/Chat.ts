// Chat for one world session: SMSG_MESSAGECHAT / SMSG_GM_MESSAGECHAT and the message of the day in,
// CMSG_MESSAGECHAT out, and the sender names the client asks for (CMSG_NAME_QUERY). Each message
// reaches the interface as CHAT_MSG_<type>, with the 3.3.5a arguments: message, author, language,
// channel string, target, flags, zone channel id, channel number, channel name, channel instance (0; FrameXML compares it with 0), line id,
// sender GUID. Layouts as AzerothCore builds and reads them (Chat/Chat.cpp BuildChatPacket,
// Handlers/ChatHandler.cpp HandleMessagechatOpcode, Server/Packets/QueryPackets.cpp).

import { CHAT_MESSAGE_TYPES as T, OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import { readPackedGuid } from "../net/UpdateObject.ts";
import type { SessionPort } from "../net/WorldSession.ts";

const TYPE_NAMES: ReadonlyMap<number, string> = new Map(Object.entries(T).map(([name, code]) => [code, name.replace(/^CHAT_MSG_/, "")]));

/** Types whose author comes with the packet (creatures, bosses); for the others the client looks the GUID up. */
const NAMED_TYPES: ReadonlySet<number> = new Set([
  T.CHAT_MSG_MONSTER_SAY, T.CHAT_MSG_MONSTER_PARTY, T.CHAT_MSG_MONSTER_YELL, T.CHAT_MSG_MONSTER_WHISPER,
  T.CHAT_MSG_MONSTER_EMOTE, T.CHAT_MSG_RAID_BOSS_EMOTE, T.CHAT_MSG_RAID_BOSS_WHISPER, T.CHAT_MSG_BATTLENET,
]);

/** AzerothCore's chat tags (Player::GetChatTag) and the flag names the interface shows. */
const CHAT_TAGS: readonly [number, string][] = [[0x04, "GM"], [0x02, "DND"], [0x01, "AFK"]];

/** HighGuid of players (0x0000) and pets (0xF140) in the GUID's top 16 bits. */
const highGuid = (guid: bigint) => Number(guid >> 48n);
const isPlayer = (guid: bigint) => highGuid(guid) === 0;
const isPet = (guid: bigint) => highGuid(guid) === 0xf140;

export interface ChatMessage {
  readonly type: number;
  readonly language: number;
  readonly sender: bigint;
  readonly senderName: string | undefined;
  readonly channel: string | undefined;
  readonly receiverName: string | undefined;
  readonly text: string;
  readonly tag: number;
}

export function parseChatMessage(payload: Uint8Array, gm: boolean): ChatMessage {
  const reader = new PacketReader(payload);
  const type = reader.u8();
  const language = reader.i32();
  const sender = reader.u64();
  reader.u32(); // flags
  let senderName: string | undefined;
  let receiverName: string | undefined;
  let channel: string | undefined;
  const sizedString = () => { reader.u32(); return reader.cString(); };
  if (NAMED_TYPES.has(type)) {
    senderName = sizedString();
    const receiver = reader.u64();
    if (receiver && !isPlayer(receiver) && !isPet(receiver)) receiverName = sizedString();
  } else if (type === T.CHAT_MSG_WHISPER_FOREIGN) {
    senderName = sizedString();
    reader.u64();
  } else if (type === T.CHAT_MSG_BG_SYSTEM_NEUTRAL || type === T.CHAT_MSG_BG_SYSTEM_ALLIANCE || type === T.CHAT_MSG_BG_SYSTEM_HORDE) {
    const receiver = reader.u64();
    if (receiver && !isPlayer(receiver)) receiverName = sizedString();
  } else if (type === T.CHAT_MSG_ACHIEVEMENT || type === T.CHAT_MSG_GUILD_ACHIEVEMENT) {
    reader.u64();
  } else {
    if (gm) senderName = sizedString();
    if (type === T.CHAT_MSG_CHANNEL) channel = reader.cString();
    reader.u64();
  }
  reader.u32(); // message length, NUL included
  const text = reader.cString();
  const tag = reader.u8();
  return { type, language, sender, senderName, channel, receiverName, text, tag };
}

export interface ChatHost {
  readonly session: SessionPort;
  /** The player's own GUID and name (known without asking). */
  readonly player: { guid: bigint; name: string };
  /** A player's name (and race, gender, class) arrived. */
  named?: (guid: bigint) => void;
  /** A language's name (Languages.dbc) by id. */
  languageName(id: number): string | undefined;
  /** Fires an interface event, or holds it until the interface runs. */
  emit(event: string, ...args: (string | number | undefined)[]): void;
  /** A joined channel by its full name: its number and zone channel id. */
  channel?(name: string): { number: number; zoneId: number } | undefined;
  /** An add-on message (LANG_ADDON): its prefix, text, channel and sender, as CHAT_MSG_ADDON names them. */
  addon?(prefix: string, text: string, channel: string, sender: string): void;
}

/** CHAT_MSG_ADDON's channel by the message's chat type (Wow.exe 0x50a0a0). */
const ADDON_CHANNELS = new Map<number, string>([
  [T.CHAT_MSG_PARTY, "PARTY"], [T.CHAT_MSG_PARTY_LEADER, "PARTY"],
  [T.CHAT_MSG_RAID, "RAID"], [T.CHAT_MSG_RAID_LEADER, "RAID"], [T.CHAT_MSG_RAID_WARNING, "RAID"],
  [T.CHAT_MSG_GUILD, "GUILD"], [T.CHAT_MSG_OFFICER, "GUILD"],
  [T.CHAT_MSG_BATTLEGROUND, "BATTLEGROUND"], [T.CHAT_MSG_BATTLEGROUND_LEADER, "BATTLEGROUND"],
  [T.CHAT_MSG_WHISPER, "WHISPER"],
]);

export class Chat {
  readonly #host: ChatHost;
  readonly #names = new Map<bigint, string>();
  readonly #details = new Map<bigint, { race: number; gender: number; classId: number }>();
  readonly #asked = new Set<bigint>();
  /** Messages waiting for their author's name. */
  readonly #waiting = new Map<bigint, ChatMessage[]>();
  #lineId = 0;

  constructor(host: ChatHost) {
    this.#host = host;
    this.#names.set(host.player.guid, host.player.name);
    const { session } = host;
    session.on(OPCODES.SMSG_MESSAGECHAT, (packet) => this.#receive(parseChatMessage(packet.payload, false)));
    session.on(OPCODES.SMSG_GM_MESSAGECHAT, (packet) => this.#receive(parseChatMessage(packet.payload, true)));
    // The message of the day: lines shown as system messages.
    session.on(OPCODES.SMSG_MOTD, (packet) => {
      const reader = new PacketReader(packet.payload);
      const lines = reader.u32();
      for (let index = 0; index < lines; index++) this.#show({
        type: T.CHAT_MSG_SYSTEM, language: 0, sender: 0n, senderName: undefined, channel: undefined,
        receiverName: undefined, text: reader.cString(), tag: 0,
      }, "");
    });
    session.on(OPCODES.SMSG_NAME_QUERY_RESPONSE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const guid = readPackedGuid(reader);
      const unknown = reader.u8() !== 0;
      const name = unknown ? undefined : reader.cString();
      if (name !== undefined) {
        this.#names.set(guid, name);
        // Then the realm, u8 race, u8 gender, u8 class (AzerothCore SendNameQueryOpcode).
        reader.cString();
        this.#details.set(guid, { race: reader.u8(), gender: reader.u8(), classId: reader.u8() });
        this.#host.named?.(guid);
      }
      const waiting = this.#waiting.get(guid) ?? [];
      this.#waiting.delete(guid);
      for (const message of waiting) this.#show(message, name ?? "");
      const callbacks = this.#whenNamed.get(guid) ?? [];
      this.#whenNamed.delete(guid);
      if (name !== undefined) for (const callback of callbacks) callback(name);
    });
  }

  /** A line the client writes itself (loot, money): CHAT_MSG_<type> with no author. */
  local(type: string, text: string): void {
    this.#host.emit(`CHAT_MSG_${type}`, text, "", "", "", "", "", 0, 0, "", 0, ++this.#lineId, "");
  }

  /** The name the client knows for a GUID. */
  nameOf(guid: bigint): string | undefined {
    return this.#names.get(guid);
  }

  /** Race, gender and class of a player whose name the client asked for. */
  detailsOf(guid: bigint): { race: number; gender: number; classId: number } | undefined {
    return this.#details.get(guid);
  }

  readonly #whenNamed = new Map<bigint, ((name: string) => void)[]>();

  /** `then` with the player's name: now when known, else once the name query answers (as 0x67d770 waits). */
  whenNamed(guid: bigint, then: (name: string) => void): void {
    const known = this.#names.get(guid);
    if (known !== undefined) return then(known);
    const list = this.#whenNamed.get(guid) ?? [];
    list.push(then);
    this.#whenNamed.set(guid, list);
    this.#asked.delete(guid);
    this.query(guid);
  }

  /** Asks the server for a player's name (and race, gender, class), unless known or asked already. */
  query(guid: bigint): void {
    if (this.#names.has(guid) || this.#asked.has(guid)) return;
    this.#asked.add(guid);
    this.#host.session.send(OPCODES.CMSG_NAME_QUERY, new PacketWriter().u64(guid).toUint8Array());
  }

  /** `SendChatMessage`: `type` is the client's chat type name (SAY, YELL, WHISPER, CHANNEL, …). */
  send(text: string, type: string, language: number, target: string | undefined): void {
    const code = (T as Record<string, number>)[`CHAT_MSG_${type.toUpperCase()}`];
    if (code === undefined) throw new Error(`Unknown chat type ${type}`);
    const writer = new PacketWriter().u32(code).u32(language);
    if (code === T.CHAT_MSG_WHISPER || code === T.CHAT_MSG_CHANNEL) writer.cString(target ?? "");
    this.#host.session.send(OPCODES.CMSG_MESSAGECHAT, writer.cString(text).toUint8Array());
  }

  #receive(message: ChatMessage): void {
    if (message.language === -1) return this.#addon(message);
    if (message.senderName !== undefined || message.sender === 0n || NAMED_TYPES.has(message.type)) {
      this.#show(message, message.senderName ?? "");
      return;
    }
    const known = this.#names.get(message.sender);
    if (known !== undefined) return this.#show(message, known);
    const waiting = this.#waiting.get(message.sender);
    if (waiting) waiting.push(message);
    else {
      this.#waiting.set(message.sender, [message]);
      this.#host.session.send(OPCODES.CMSG_NAME_QUERY, new PacketWriter().u64(message.sender).toUint8Array());
    }
  }

  /**
   * Add-on traffic (LANG_ADDON): CHAT_MSG_ADDON (event 0xbe, Wow.exe 0x50a0a0) with the prefix (the
   * text before its first tab), the rest, the channel by chat type (PARTY, RAID, GUILD, BATTLEGROUND,
   * WHISPER, else UNKNOWN) and the sender's name. Nothing is shown in the chat.
   */
  #addon(message: ChatMessage): void {
    const tab = message.text.indexOf("	");
    if (tab < 0) return;
    const prefix = message.text.slice(0, tab), text = message.text.slice(tab + 1);
    const channel = ADDON_CHANNELS.get(message.type) ?? "UNKNOWN";
    const sender = message.senderName ?? this.#names.get(message.sender) ?? "";
    this.#host.addon?.(prefix, text, channel, sender);
    this.#host.emit("CHAT_MSG_ADDON", prefix, text, channel, sender);
  }

  #show(message: ChatMessage, author: string): void {
    const type = TYPE_NAMES.get(message.type);
    if (!type) return;
    const flags = CHAT_TAGS.find(([bit]) => message.tag & bit)?.[1] ?? "";
    const language = message.language > 0 ? this.#host.languageName(message.language) ?? "" : "";
    // A channel message names its channel "N. Name", with the zone channel id and number (FrameXML matches either).
    const channel = message.channel ? this.#host.channel?.(message.channel) : undefined;
    const channelString = message.channel ? (channel ? `${channel.number}. ${message.channel}` : message.channel) : "";
    this.#host.emit(`CHAT_MSG_${type}`,
      message.text, author, language, channelString, message.receiverName ?? "", flags,
      channel?.zoneId ?? 0, channel?.number ?? 0, message.channel ?? "", 0, ++this.#lineId,
      message.sender ? `0x${message.sender.toString(16).toUpperCase().padStart(16, "0")}` : "");
  }
}

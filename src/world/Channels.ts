// Chat channels and text emotes for one world session.
//
// Channels: after login the client joins the starting channels itself (AzerothCore's
// Player::UpdateLocalChannels: "the client handles it automatically after loading"): every
// ChatChannels.dbc channel with the INITIAL flag, the city-only ones only in a city (AreaTable flag
// 0x8), named by the channel's pattern with the zone's name ("Allgemein - %s"). The server confirms
// with SMSG_CHANNEL_NOTIFY; the client numbers channels in join order.
//
// Emotes: DoEmote sends CMSG_TEXT_EMOTE; SMSG_TEXT_EMOTE comes back to everyone around, and the
// client words it from EmotesText.dbc / EmotesTextData.dbc for the case (slot 0 others with a target,
// 1 to you, 2 you with a target, 4 others, 6 you).

import { OPCODES } from "../generated/protocol.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";

export const CHANNEL_FLAG = { initial: 0x1, zoneDependent: 0x2, global: 0x4, cityOnly: 0x10, guildRequired: 0x20000, lfg: 0x40000 } as const;
const NOTICE = { 0x02: "YOU_JOINED", 0x03: "YOU_LEFT" } as const;

export interface ChannelDefinition { id: number; flags: number; pattern: string; name: string }
export interface JoinedChannel { number: number; name: string; zoneId: number }
export interface EmoteText { id: number; token: string; /** The emote it plays (Emotes.dbc). */ emote?: number; texts: readonly (string | undefined)[] }

export interface ChannelsHost {
  readonly session: SessionPort;
  readonly player: { guid: bigint; name: string };
  emit(event: string, ...args: (string | number | undefined)[]): void;
  nameOf(guid: bigint): string | undefined;
}

export class Channels {
  readonly #host: ChannelsHost;
  readonly joined: JoinedChannel[] = [];
  #definitions: ChannelDefinition[] = [];
  #emotes: EmoteText[] = [];

  constructor(host: ChannelsHost) {
    this.#host = host;
    host.session.on(OPCODES.SMSG_CHANNEL_NOTIFY, (packet) => {
      const reader = new PacketReader(packet.payload);
      const type = reader.u8();
      const name = reader.cString();
      if (type === 0x02) {
        reader.u8(); // channel flags
        const zoneId = reader.u32();
        const number = this.#freeNumber();
        this.joined.push({ number, name, zoneId });
        this.joined.sort((a, b) => a.number - b.number);
        this.#notice("YOU_JOINED", name);
      } else if (type === 0x03) {
        this.#notice("YOU_LEFT", name);
        const at = this.joined.findIndex((channel) => channel.name === name);
        if (at >= 0) this.joined.splice(at, 1);
      }
    });
    host.session.on(OPCODES.SMSG_TEXT_EMOTE, (packet) => {
      const reader = new PacketReader(packet.payload);
      const sender = reader.u64();
      const emoteId = reader.u32();
      reader.u32(); // emote variant
      reader.u32(); // target name length
      const target = reader.cString();
      const emote = this.#emotes.find((each) => each.id === emoteId);
      if (!emote) return;
      const me = sender === host.player.guid;
      const toMe = target === host.player.name && !me;
      const slot = me ? (target ? 2 : 6) : toMe ? 1 : target ? 0 : 4;
      const pattern = emote.texts[slot];
      if (!pattern) return;
      const author = me ? host.player.name : host.nameOf(sender) ?? "";
      const text = me ? pattern.replace("%s", target) : toMe ? pattern.replace("%s", author)
        : pattern.replace("%1$s", author).replace("%2$s", target).replace("%s", author);
      host.emit("CHAT_MSG_TEXT_EMOTE", text, author, "", "", "", "", 0, 0, "", 0, 0, `0x${sender.toString(16).toUpperCase().padStart(16, "0")}`);
    });
  }

  /** The client's tables are loaded: the channel definitions and the emote texts. */
  configure(definitions: ChannelDefinition[], emotes: EmoteText[]): void {
    this.#definitions = definitions;
    this.#emotes = emotes;
  }

  /** Joins the starting channels for this zone (after login). */
  joinStarting(zoneName: string, inCity: boolean): void {
    for (const channel of this.#definitions) {
      if (!(channel.flags & CHANNEL_FLAG.initial)) continue;
      if ((channel.flags & CHANNEL_FLAG.cityOnly) && !inCity) continue;
      const name = channel.flags & CHANNEL_FLAG.zoneDependent ? channel.pattern.replace("%s", zoneName) : channel.pattern;
      this.join(name, channel.id);
    }
  }

  /** The window-1 defaults: the starting channels by name and zone channel id. */
  startingChannels(): { name: string; zoneId: number }[] {
    return this.#definitions.filter((channel) => channel.flags & CHANNEL_FLAG.initial).map((channel) => ({ name: channel.name, zoneId: channel.id }));
  }

  join(name: string, zoneId = 0, password = ""): void {
    this.#host.session.send(OPCODES.CMSG_JOIN_CHANNEL, new PacketWriter().u32(zoneId).u8(0).u8(0).cString(name).cString(password).toUint8Array());
  }

  leave(name: string): void {
    this.#host.session.send(OPCODES.CMSG_LEAVE_CHANNEL, new PacketWriter().u32(0).cString(name).toUint8Array());
  }

  byName(name: string): JoinedChannel | undefined {
    return this.joined.find((channel) => channel.name.toLowerCase() === name.toLowerCase());
  }

  byNumber(number: number): JoinedChannel | undefined {
    return this.joined.find((channel) => channel.number === number);
  }

  /** `DoEmote(token, target)`: false when the client has no such emote. */
  /** A text emote by its token (EmotesText.dbc), if there is one. */
  emoteNamed(token: string): EmoteText | undefined {
    return this.#emotes.find((each) => each.token === token.toUpperCase());
  }

  emote(token: string, target: bigint): boolean {
    const emote = this.#emotes.find((each) => each.token === token.toUpperCase());
    if (!emote) return false;
    this.#host.session.send(OPCODES.CMSG_TEXT_EMOTE, new PacketWriter().u32(emote.id).u32(0).u64(target).toUint8Array());
    return true;
  }

  #freeNumber(): number {
    let number = 1;
    while (this.joined.some((channel) => channel.number === number)) number++;
    return number;
  }

  #notice(type: (typeof NOTICE)[keyof typeof NOTICE], name: string): void {
    const channel = this.byName(name);
    const number = channel?.number ?? 0;
    this.#host.emit("CHAT_MSG_CHANNEL_NOTICE", type, "", "", `${number}. ${name}`, "", "", channel?.zoneId ?? 0, number, name, 0, 0, "");
  }
}

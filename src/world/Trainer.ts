// Trainers: what a class or profession trainer teaches, and learning from them; the C functions the
// client's load-on-demand Blizzard_TrainerUI (ClassTrainerFrame) calls.
//
// Packets as AzerothCore 3.3.5 writes them (NPCHandler.cpp SendTrainerList, TrainerBuySpell):
//   CMSG_TRAINER_LIST (trainer u64; a right click on a trainer without gossip, or its gossip option).
//   SMSG_TRAINER_LIST: trainer u64, trainer type u32 (0 class, 2 tradeskill), count u32, per spell 38
//     bytes: spell u32, state u8 (0 can learn, 1 cannot yet, 2 known), cost u32, primary profession
//     u32 ×2, required level u8, required skill u32, skill value u32, previous spell u32, required
//     spell u32, u32; then the greeting.
//   CMSG_TRAINER_BUY_SPELL (trainer u64, spell u32) → SMSG_TRAINER_BUY_SUCCEEDED (trainer u64, spell
//     u32), the list comes again; or SMSG_TRAINER_BUY_FAILED (trainer u64, spell u32, reason u32).
// The interface hears TRAINER_SHOW, TRAINER_UPDATE, TRAINER_CLOSED. The list groups the services under
// the skill line that teaches them (SkillLineAbility, through the spell records), each line a header
// that can be collapsed; the type filters (available, unavailable, used) start with the first two on.

import { OPCODES } from "../generated/protocol.ts";
import type { Lua } from "../lua/Lua.ts";
import { PacketReader } from "../net/PacketReader.ts";
import { PacketWriter } from "../net/PacketWriter.ts";
import type { SessionPort } from "../net/WorldSession.ts";
import type { SpellRecord } from "../gateway/SpellRecords.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";

export interface TrainerSpell {
  spell: number;
  /** 0 can learn now, 1 not yet, 2 known. */
  state: number;
  cost: number;
  level: number;
  skill: number;
  skillValue: number;
  /** The spells it needs first (previous rank, required spell). */
  requires: number[];
}

const SERVICE_TYPE = ["available", "unavailable", "used"] as const;

export interface TrainerHost {
  readonly session: SessionPort;
  emit(event: string, ...args: (string | number | undefined)[]): void;
  setNpc(guid: bigint | undefined): void;
  /** Spell records for the list (names, ranks, icons, skill lines); the window opens once they are there. */
  load(spells: number[]): Promise<void>;
  spell(id: number): SpellRecord | undefined;
  log(message: string, error: unknown): void;
}

type Row = { header: string; expanded: boolean } | { service: TrainerSpell; line: string };

export class Trainer {
  readonly #host: TrainerHost;
  trainer: bigint | undefined;
  type = 0;
  greeting = "";
  spells: TrainerSpell[] = [];
  selected = 0;
  readonly filters = new Map<string, boolean>([["available", true], ["unavailable", true], ["used", false]]);
  readonly #collapsed = new Set<string>();

  constructor(host: TrainerHost) {
    this.#host = host;
    const { session } = host;
    session.on(OPCODES.SMSG_TRAINER_LIST, (packet) => {
      const r = new PacketReader(packet.payload);
      const trainer = r.u64();
      const type = r.u32();
      const count = r.u32();
      const spells: TrainerSpell[] = [];
      for (let i = 0; i < count && r.remaining >= 38; i++) {
        const spell = r.u32();
        const state = r.u8();
        const cost = r.u32();
        r.u32(); r.u32();
        const level = r.u8();
        const skill = r.u32();
        const skillValue = r.u32();
        const requires = [r.u32(), r.u32(), r.u32()].filter(Boolean);
        spells.push({ spell, state, cost, level, skill, skillValue, requires });
      }
      const greeting = r.remaining > 0 ? r.cString() : "";
      const opening = this.trainer !== trainer;
      this.trainer = trainer;
      this.type = type;
      this.greeting = greeting;
      this.spells = spells;
      host.setNpc(trainer);
      void host.load([...spells.map((each) => each.spell), ...spells.flatMap((each) => each.requires)])
        .catch((error: unknown) => host.log("trainer spells", error))
        .then(() => { if (this.trainer === trainer) host.emit(opening ? "TRAINER_SHOW" : "TRAINER_UPDATE"); });
    });
    session.on(OPCODES.SMSG_TRAINER_BUY_SUCCEEDED, (packet) => {
      const r = new PacketReader(packet.payload);
      r.u64();
      const spell = r.u32();
      const known = this.spells.find((each) => each.spell === spell);
      if (known) known.state = 2;
      host.emit("TRAINER_UPDATE");
    });
  }

  list(guid: bigint): void {
    this.#host.session.send(OPCODES.CMSG_TRAINER_LIST, new PacketWriter().u64(guid).toUint8Array());
  }

  /** The list as the frame shows it: headers by skill line, their services under them, filtered. */
  rows(): Row[] {
    const lines = new Map<string, TrainerSpell[]>();
    for (const service of this.spells) {
      if (!this.filters.get(SERVICE_TYPE[service.state] ?? "available")) continue;
      const line = this.#host.spell(service.spell)?.skillLines[0]?.name ?? "";
      lines.set(line, [...lines.get(line) ?? [], service]);
    }
    const rows: Row[] = [];
    for (const [line, services] of lines) {
      const expanded = !this.#collapsed.has(line);
      rows.push({ header: line, expanded });
      if (expanded) for (const service of services) rows.push({ service, line });
    }
    return rows;
  }

  buy(service: TrainerSpell): void {
    if (this.trainer === undefined) return;
    this.#host.session.send(OPCODES.CMSG_TRAINER_BUY_SPELL, new PacketWriter().u64(this.trainer).u32(service.spell).toUint8Array());
  }

  /**
   * Collapses or expands a header (all with none named). TRAINER_UPDATE only when something changed,
   * and after the call: the frame's handler selects a skill, which expands its header again.
   */
  collapse(line: string | undefined, collapsed: boolean): void {
    const lines = line === undefined ? [...new Set(this.spells.map((each) => this.#host.spell(each.spell)?.skillLines[0]?.name ?? ""))] : [line];
    let changed = false;
    for (const each of lines) {
      if (this.#collapsed.has(each) === collapsed) continue;
      changed = true;
      if (collapsed) this.#collapsed.add(each); else this.#collapsed.delete(each);
    }
    if (changed) queueMicrotask(() => this.#host.emit("TRAINER_UPDATE"));
  }

  close(): void {
    if (this.trainer === undefined) return;
    this.trainer = undefined;
    this.spells = [];
    this.selected = 0;
    this.#host.emit("TRAINER_CLOSED");
    this.#host.setNpc(undefined);
  }
}

/** The trainer functions (Blizzard_TrainerUI). */
export function installTrainerApi(runtime: UiRuntime, trainer: Trainer, spell: (id: number) => SpellRecord | undefined, playerLevel: () => number,
  say: (text: string) => string = (text) => text, describe: (record: SpellRecord) => string = (record) => record.text.description): void {
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const row = (vm: Lua, at = 1) => trainer.rows()[(vm.toNumber(at) ?? 0) - 1];
  const service = (vm: Lua, at = 1) => { const found = row(vm, at); return found && "service" in found ? found.service : undefined; };
  fn("GetNumTrainerServices", (vm) => { vm.pushNumber(trainer.rows().length); return 1; });
  // GetTrainerServiceInfo(index): name, rank (sub text), type ("header", "available", "unavailable", "used"), expanded.
  fn("GetTrainerServiceInfo", (vm) => {
    const found = row(vm);
    if (!found) return 0;
    if ("header" in found) { vm.pushString(found.header); vm.pushString(""); vm.pushString("header"); vm.push(found.expanded ? 1 : undefined); return 4; }
    const record = spell(found.service.spell);
    vm.push(record?.name); vm.pushString(record?.rank ?? ""); vm.pushString(SERVICE_TYPE[found.service.state] ?? "available"); vm.pushNil();
    return 4;
  });
  fn("GetTrainerServiceIcon", (vm) => { const s = service(vm); vm.push(s ? spell(s.spell)?.icon : undefined); return 1; });
  // moneyCost, talentCost, professionCost.
  fn("GetTrainerServiceCost", (vm) => { vm.pushNumber(service(vm)?.cost ?? 0); vm.pushNumber(0); vm.pushNumber(0); return 3; });
  fn("GetTrainerServiceLevelReq", (vm) => { vm.pushNumber(service(vm)?.level ?? 0); return 1; });
  fn("GetTrainerServiceSkillReq", () => 0);
  fn("GetTrainerServiceNumAbilityReq", (vm) => { vm.pushNumber(service(vm)?.requires.length ?? 0); return 1; });
  // GetTrainerServiceAbilityReq(index, n): ability name, has it.
  fn("GetTrainerServiceAbilityReq", (vm) => {
    const s = service(vm);
    const id = s?.requires[(vm.toNumber(2) ?? 0) - 1];
    if (!id) return 0;
    const record = spell(id);
    vm.push(record ? (record.rank ? `${record.name} (${record.rank})` : record.name) : undefined);
    vm.push(trainer.spells.find((each) => each.spell === id)?.state === 2 ? 1 : undefined);
    return 2;
  });
  fn("GetTrainerServiceStepReq", () => 0);
  // The spell's description with its numbers filled in, as its tooltip shows it.
  fn("GetTrainerServiceDescription", (vm) => { const s = service(vm); const record = s ? spell(s.spell) : undefined; vm.push(record ? describe(record) : undefined); return 1; });
  fn("GetTrainerServiceSkillLine", (vm) => { const found = row(vm); vm.push(found && "service" in found ? found.line : undefined); return 1; });
  fn("GetTrainerServiceItemLink", () => 0);
  fn("BuyTrainerService", (vm) => { const s = service(vm); if (s) trainer.buy(s); return 0; });
  fn("SelectTrainerService", (vm) => {
    const index = vm.toNumber(1) ?? 0;
    if (index === trainer.selected) return 0;
    trainer.selected = index;
    queueMicrotask(() => runtime.fireEvent("TRAINER_DESCRIPTION_UPDATE"));
    return 0;
  });
  fn("GetTrainerSelectionIndex", (vm) => { vm.pushNumber(trainer.selected); return 1; });
  fn("CloseTrainer", () => { trainer.close(); return 0; });
  fn("GetTrainerGreetingText", (vm) => { vm.pushString(say(trainer.greeting)); return 1; });
  fn("IsTradeskillTrainer", (vm) => { vm.push(trainer.type === 2 ? 1 : undefined); return 1; });
  fn("GetTrainerServiceTypeFilter", (vm) => { vm.push(trainer.filters.get(vm.toString(1) ?? "") ? 1 : undefined); return 1; });
  fn("SetTrainerServiceTypeFilter", (vm) => {
    const type = vm.toString(1) ?? "";
    if (trainer.filters.get(type) === vm.toBoolean(2)) return 0;
    trainer.filters.set(type, vm.toBoolean(2));
    queueMicrotask(() => runtime.fireEvent("TRAINER_UPDATE"));
    return 0;
  });
  const lineAt = (vm: Lua) => { const index = vm.toNumber(1) ?? 0; const found = trainer.rows()[index - 1]; return index === 0 ? undefined : found && "header" in found ? found.header : ""; };
  fn("ExpandTrainerSkillLine", (vm) => { trainer.collapse(lineAt(vm), false); return 0; });
  fn("CollapseTrainerSkillLine", (vm) => { trainer.collapse(lineAt(vm), true); return 0; });
  void playerLevel;
}

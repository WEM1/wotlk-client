// The C functions FrameXML's GossipFrame, QuestFrame, QuestInfo and QuestLogFrame call (3.3.5a),
// over src/world/Quests.ts.
//
// Engine rules here, not in FrameXML: a quest is trivial (grey) at or below the player's grey level
// (the client's level formula: 0 up to level 5, level − 5 − level/10 up to 39, level − 1 − level/5
// up to 59, level − 9 above), and GetQuestGreenRange is the gap between the player's level and one
// above the grey level. Quest links are "|cffffff00|Hquest:<id>:<level>|h[<title>]|h|r".
// NPC and quest texts carry placeholders the client fills in: $N name, $C class, $R race,
// $G<male>:<female>; by the player's gender, $B a line break (either case).

import type { Lua } from "../lua/Lua.ts";
import type { UiRuntime } from "../ui/UiRuntime.ts";
import { QUEST_FLAG_DAILY, type GossipQuest, type QuestItem, type QuestRewards, type Quests } from "./Quests.ts";

export interface QuestApiHost {
  readonly quests: Quests;
  playerLevel(): number;
  /** The header over a quest in the log: its zone (AreaTable) or sort (QuestSort, negative). */
  header(zoneOrSort: number): string;
  /** An item's name, icon, quality and link once known. */
  item(entry: number): { name: string; icon: string; quality: number; link: string } | undefined;
  /** Sends a world packet. */
  send(opcode: number, payload: Uint8Array): void;
  removeQuest(slot: number): void;
  /** The player as the texts name them: name, race and class in this locale, gender (0 male). */
  player(): { name: string; race: string; className: string; gender: number };
}

/** Fills a quest or NPC text's placeholders for the player. */
export function personalize(text: string, player: { name: string; race: string; className: string; gender: number }): string {
  return text
    .replace(/\$[gG]\s*([^:;]*):([^;]*);/g, (_whole, male: string, female: string) => (player.gender === 1 ? female : male).trim())
    .replace(/\$[bB]/g, "\n")
    .replace(/\$[nN]/g, player.name)
    .replace(/\$[cC]/g, player.className)
    .replace(/\$[rR]/g, player.race);
}

/** The highest level that is grey to the player (no experience). */
export function greyLevel(level: number): number {
  if (level <= 5) return 0;
  if (level <= 39) return level - 5 - Math.floor(level / 10);
  if (level <= 59) return level - 1 - Math.floor(level / 5);
  return level - 9;
}

export function installQuestApi(runtime: UiRuntime, host: QuestApiHost): void {
  const { quests } = host;
  const fn = (name: string, body: (vm: Lua) => number) => runtime.setGlobalFunction(name, body);
  const trivial = (level: number) => level > 0 && level <= greyLevel(host.playerLevel());
  const flag = (vm: Lua, value: boolean) => { vm.push(value ? 1 : undefined); return 1; };
  const index = (vm: Lua, at = 1) => vm.toNumber(at) ?? 0;

  // ------------------------------------------------------------------ gossip
  const gossipQuests = (active: boolean) => quests.gossip?.quests.filter((quest) => quest.active === active) ?? [];
  const say = (text: string) => personalize(text, host.player());
  fn("GetGossipText", (vm) => { vm.pushString(say(quests.gossipText())); return 1; });
  fn("GetNumGossipOptions", (vm) => { vm.pushNumber(quests.gossip?.options.length ?? 0); return 1; });
  fn("GetGossipOptions", (vm) => {
    const options = quests.gossip?.options ?? [];
    for (const option of options) { vm.pushString(option.text); vm.pushString(option.type); }
    return options.length * 2;
  });
  fn("GetNumGossipAvailableQuests", (vm) => { vm.pushNumber(gossipQuests(false).length); return 1; });
  // title, level, isTrivial, isDaily, isRepeatable per quest.
  fn("GetGossipAvailableQuests", (vm) => {
    const list = gossipQuests(false);
    for (const quest of list) {
      vm.pushString(quest.title); vm.pushNumber(quest.level); vm.push(trivial(quest.level) ? 1 : undefined);
      vm.push(quest.flags & QUEST_FLAG_DAILY ? 1 : undefined); vm.push(quest.repeatable ? 1 : undefined);
    }
    return list.length * 5;
  });
  fn("GetNumGossipActiveQuests", (vm) => { vm.pushNumber(gossipQuests(true).length); return 1; });
  // title, level, isTrivial, isComplete per quest (complete: the reward icon 4).
  fn("GetGossipActiveQuests", (vm) => {
    const list = gossipQuests(true);
    for (const quest of list) {
      vm.pushString(quest.title); vm.pushNumber(quest.level); vm.push(trivial(quest.level) ? 1 : undefined);
      vm.push(quest.icon === 4 ? 1 : undefined);
    }
    return list.length * 4;
  });
  fn("SelectGossipOption", (vm) => { quests.selectGossipOption(index(vm)); return 0; });
  fn("SelectGossipAvailableQuest", (vm) => { quests.selectQuest(gossipQuests(false)[index(vm) - 1], quests.gossip?.npc); return 0; });
  fn("SelectGossipActiveQuest", (vm) => { quests.selectQuest(gossipQuests(true)[index(vm) - 1], quests.gossip?.npc); return 0; });
  fn("CloseGossip", () => { quests.closeGossip(); return 0; });
  fn("ForceGossip", (vm) => flag(vm, false));

  // ------------------------------------------------------------------ the quest giver's greeting
  const greeting = (active: boolean): GossipQuest[] => {
    const panel = quests.panel;
    return panel?.kind === "greeting" ? panel.quests.filter((quest) => quest.active === active) : [];
  };
  fn("GetGreetingText", (vm) => { const panel = quests.panel; vm.pushString(say(panel?.kind === "greeting" ? panel.text : "")); return 1; });
  fn("GetNumAvailableQuests", (vm) => { vm.pushNumber(greeting(false).length); return 1; });
  fn("GetNumActiveQuests", (vm) => { vm.pushNumber(greeting(true).length); return 1; });
  fn("GetAvailableTitle", (vm) => { vm.push(greeting(false)[index(vm) - 1]?.title); return 1; });
  fn("GetActiveTitle", (vm) => { vm.push(greeting(true)[index(vm) - 1]?.title); return 1; });
  fn("GetAvailableLevel", (vm) => { vm.pushNumber(greeting(false)[index(vm) - 1]?.level ?? 0); return 1; });
  fn("GetActiveLevel", (vm) => { vm.pushNumber(greeting(true)[index(vm) - 1]?.level ?? 0); return 1; });
  fn("GetAvailableQuestInfo", (vm) => {
    const quest = greeting(false)[index(vm) - 1];
    vm.push(quest && trivial(quest.level) ? 1 : undefined); vm.push(quest && quest.flags & QUEST_FLAG_DAILY ? 1 : undefined); vm.push(quest?.repeatable ? 1 : undefined);
    return 3;
  });
  fn("IsActiveQuestTrivial", (vm) => { const quest = greeting(true)[index(vm) - 1]; return flag(vm, quest !== undefined && trivial(quest.level)); });
  fn("SelectAvailableQuest", (vm) => { quests.selectQuest(greeting(false)[index(vm) - 1], quests.panel?.npc); return 0; });
  fn("SelectActiveQuest", (vm) => { quests.selectQuest(greeting(true)[index(vm) - 1], quests.panel?.npc); return 0; });

  // ------------------------------------------------------------------ details, progress, reward
  const panelText = (kind: string, key: "title" | "text" | "objectives") => {
    const panel = quests.panel as Record<string, unknown> | undefined;
    return panel && (kind === "" || panel["kind"] === kind) ? say(String(panel[key] ?? "")) : "";
  };
  fn("GetTitleText", (vm) => { vm.pushString(panelText("", "title")); return 1; });
  fn("GetQuestText", (vm) => { vm.pushString(panelText("detail", "text")); return 1; });
  fn("GetObjectiveText", (vm) => { vm.pushString(panelText("detail", "objectives")); return 1; });
  fn("GetProgressText", (vm) => { vm.pushString(panelText("progress", "text")); return 1; });
  fn("GetRewardText", (vm) => { vm.pushString(panelText("reward", "text")); return 1; });
  fn("AcceptQuest", () => { quests.accept(); return 0; });
  fn("DeclineQuest", () => { quests.closePanel(); return 0; });
  fn("CloseQuest", () => { quests.closePanel(); return 0; });
  fn("CompleteQuest", () => { quests.complete(); return 0; });
  fn("GetQuestReward", (vm) => { quests.chooseReward(index(vm)); return 0; });
  fn("IsQuestCompletable", (vm) => { const panel = quests.panel; return flag(vm, panel?.kind === "progress" && panel.completable); });
  fn("QuestGetAutoAccept", (vm) => { const panel = quests.panel; return flag(vm, panel?.kind === "detail" && panel.autoAccept); });
  // QUEST_FLAGS_FLAGS_PVP (0x2000).
  fn("QuestFlagsPVP", (vm) => { const panel = quests.panel; return flag(vm, panel !== undefined && "flags" in panel && (panel.flags & 0x2000) !== 0); });
  fn("GetSuggestedGroupNum", (vm) => { const panel = quests.panel; vm.pushNumber(panel?.kind === "detail" ? panel.suggested : 0); return 1; });
  fn("GetQuestMoneyToGet", (vm) => { const panel = quests.panel; vm.pushNumber(panel?.kind === "progress" ? panel.money : 0); return 1; });
  const rewards = (): QuestRewards | undefined => {
    const panel = quests.panel;
    return panel && (panel.kind === "detail" || panel.kind === "reward") ? panel.rewards : undefined;
  };
  const panelItems = (type: string): QuestItem[] => {
    const panel = quests.panel;
    if (type === "required") return panel?.kind === "progress" ? panel.items : [];
    if (type === "choice") return rewards()?.choices ?? [];
    return rewards()?.rewards ?? [];
  };
  fn("GetNumQuestItems", (vm) => { vm.pushNumber(panelItems("required").length); return 1; });
  fn("GetNumQuestRewards", (vm) => { vm.pushNumber(panelItems("reward").length); return 1; });
  fn("GetNumQuestChoices", (vm) => { vm.pushNumber(panelItems("choice").length); return 1; });
  const pushItem = (vm: Lua, entry: QuestItem | undefined) => {
    if (!entry) return 0;
    const item = host.item(entry.item);
    vm.pushString(item?.name ?? ""); vm.pushString(item?.icon ?? ""); vm.pushNumber(entry.count); vm.pushNumber(item?.quality ?? 1); vm.pushNumber(1);
    return 5;
  };
  // GetQuestItemInfo(type, index): name, texture, numItems, quality, isUsable.
  fn("GetQuestItemInfo", (vm) => pushItem(vm, panelItems(vm.toString(1) ?? "")[index(vm, 2) - 1]));
  fn("GetQuestItemLink", (vm) => {
    const entry = panelItems(vm.toString(1) ?? "")[index(vm, 2) - 1];
    vm.push(entry ? host.item(entry.item)?.link : undefined);
    return 1;
  });
  fn("GetRewardMoney", (vm) => { vm.pushNumber(Math.max(0, rewards()?.money ?? 0)); return 1; });
  fn("GetRewardXP", (vm) => { vm.pushNumber(rewards()?.xp ?? 0); return 1; });
  fn("GetRewardHonor", (vm) => { vm.pushNumber(rewards()?.honor ?? 0); return 1; });
  fn("GetRewardTalents", (vm) => { vm.pushNumber(rewards()?.talents ?? 0); return 1; });
  fn("GetRewardArenaPoints", (vm) => { vm.pushNumber(rewards()?.arena ?? 0); return 1; });
  fn("GetRewardTitle", (vm) => { vm.pushNil(); return 1; });
  fn("GetRewardSpell", () => 0);
  fn("GetQuestBackgroundMaterial", () => 0);

  // ------------------------------------------------------------------ the quest log
  const rows = () => quests.rows((zoneOrSort) => host.header(zoneOrSort));
  const row = (at: number) => rows()[at - 1];
  const entryAt = (at: number) => {
    const found = row(at);
    return found && "entry" in found ? found : undefined;
  };
  const current = (vm: Lua, at = 1) => entryAt(vm.isNoneOrNil(at) ? quests.selected : index(vm, at));
  fn("GetNumQuestLogEntries", (vm) => { vm.pushNumber(rows().length); vm.pushNumber(quests.entries().length); return 2; });
  // GetQuestLogTitle(index): title, level, tag, suggestedGroup, isHeader, isCollapsed, isComplete, isDaily, questID.
  fn("GetQuestLogTitle", (vm) => {
    const found = row(index(vm));
    if (!found) return 0;
    if ("header" in found) {
      vm.pushString(found.header); vm.pushNumber(0); vm.pushNil(); vm.pushNumber(0); vm.pushNumber(1); vm.push(found.collapsed ? 1 : undefined);
      vm.pushNil(); vm.pushNil(); vm.pushNumber(0);
      return 9;
    }
    const { entry, template } = found;
    vm.pushString(template?.title ?? ""); vm.pushNumber(template?.level ?? 0); vm.pushNil(); vm.pushNumber(template?.suggested ?? 0);
    vm.pushNil(); vm.pushNil(); vm.push(entry.state & 1 ? 1 : entry.state & 2 ? -1 : undefined);
    vm.push(template && template.flags & QUEST_FLAG_DAILY ? 1 : undefined); vm.pushNumber(entry.questId);
    return 9;
  });
  fn("SelectQuestLogEntry", (vm) => { quests.selected = index(vm); return 0; });
  fn("GetQuestLogSelection", (vm) => { vm.pushNumber(quests.selected); return 1; });
  fn("GetQuestLogQuestText", (vm) => { const found = current(vm); vm.pushString(say(found?.template?.details ?? "")); vm.pushString(say(found?.template?.objectives ?? "")); return 2; });
  const leaderboard = (found: ReturnType<typeof current>) => (found?.template ? quests.objectives(found.entry, found.template) : []);
  fn("GetNumQuestLeaderBoards", (vm) => { vm.pushNumber(leaderboard(current(vm)).length); return 1; });
  // GetQuestLogLeaderBoard(objective, [questIndex]): text, type, finished.
  fn("GetQuestLogLeaderBoard", (vm) => {
    const line = leaderboard(current(vm, 2))[index(vm) - 1];
    if (!line) return 0;
    vm.pushString(line.text); vm.pushString(line.type); vm.push(line.done ? 1 : undefined);
    return 3;
  });
  fn("GetQuestLogRequiredMoney", (vm) => { const money = current(vm)?.template?.money ?? 0; vm.pushNumber(money < 0 ? -money : 0); return 1; });
  fn("GetQuestLogRewardMoney", (vm) => { const money = current(vm)?.template?.money ?? 0; vm.pushNumber(Math.max(0, money)); return 1; });
  fn("GetNumQuestLogRewards", (vm) => { vm.pushNumber(current(vm)?.template?.rewards.length ?? 0); return 1; });
  fn("GetNumQuestLogChoices", (vm) => { vm.pushNumber(current(vm)?.template?.choices.length ?? 0); return 1; });
  const logItem = (vm: Lua, pairs: [number, number][] | undefined) => {
    const pair = pairs?.[index(vm) - 1];
    return pushItem(vm, pair && { item: pair[0], count: pair[1], display: 0 });
  };
  fn("GetQuestLogRewardInfo", (vm) => logItem(vm, entryAt(quests.selected)?.template?.rewards));
  fn("GetQuestLogChoiceInfo", (vm) => logItem(vm, entryAt(quests.selected)?.template?.choices));
  fn("GetQuestLogItemLink", (vm) => {
    const template = entryAt(quests.selected)?.template;
    const pair = (vm.toString(1) === "choice" ? template?.choices : template?.rewards)?.[index(vm, 2) - 1];
    vm.push(pair ? host.item(pair[0])?.link : undefined);
    return 1;
  });
  for (const name of ["GetQuestLogRewardHonor", "GetQuestLogRewardTalents", "GetQuestLogRewardArenaPoints", "GetNumQuestLogRewardFactions", "GetDailyQuestsCompleted"]) fn(name, (vm) => { vm.pushNumber(0); return 1; });
  fn("GetQuestLogRewardXP", (vm) => { vm.pushNumber(0); return 1; });
  fn("GetMaxDailyQuests", (vm) => { vm.pushNumber(25); return 1; });
  // Quest watches (the objective tracker): AddQuestWatch(logIndex[, seconds]), by quest so they follow
  // the quest when the log's rows move.
  quests.headerNames = (zoneOrSort) => host.header(zoneOrSort);
  const questAt = (vm: Lua, at = 1) => entryAt(index(vm, at))?.entry.questId;
  fn("AddQuestWatch", (vm) => {
    const questId = questAt(vm);
    const seconds = vm.toNumber(2);
    if (questId !== undefined) quests.watched.set(questId, seconds ? performance.now() + seconds * 1000 : 0);
    return 0;
  });
  fn("RemoveQuestWatch", (vm) => { const questId = questAt(vm); if (questId !== undefined) quests.watched.delete(questId); return 0; });
  fn("IsQuestWatched", (vm) => { const questId = questAt(vm); return flag(vm, questId !== undefined && quests.watches().includes(questId)); });
  fn("GetNumQuestWatches", (vm) => { vm.pushNumber(quests.watches().length); return 1; });
  const rowOfQuest = (questId: number | undefined) => rows().findIndex((each) => "entry" in each && each.entry.questId === questId) + 1;
  fn("GetQuestIndexForWatch", (vm) => { const row = rowOfQuest(quests.watches()[index(vm) - 1]); vm.push(row || undefined); return 1; });
  fn("GetQuestWatchIndex", (vm) => { const at = quests.watches().indexOf(questAt(vm) ?? -1); vm.push(at >= 0 ? at + 1 : undefined); return 1; });
  fn("ShiftQuestWatches", () => 0);
  fn("GetQuestLogSpecialItemInfo", () => 0);
  fn("GetQuestLogCompletionText", (vm) => { vm.push(current(vm)?.template?.completedText || undefined); return 1; });
  fn("GetQuestIndexForTimer", () => 0);
  fn("GetQuestSortIndex", () => 0);
  fn("GetAbandonQuestItems", () => 0);
  fn("QuestLogPushQuest", () => 0);
  fn("GetQuestResetTime", (vm) => { vm.pushNumber(0); return 1; });
  // Prepares the selected quest's reputation rewards for GetQuestLogRewardFactionInfo (none are read yet).
  fn("ProcessQuestLogRewardFactions", () => 0);
  fn("GetQuestLogRewardFactionInfo", () => 0);
  for (const name of ["GetQuestLogRewardSpell", "GetQuestLogRewardTitle", "GetQuestLogTimeLeft", "GetQuestLogPushable", "IsCurrentQuestFailed"]) fn(name, () => 0);
  fn("GetQuestLogGroupNum", (vm) => { vm.pushNumber(current(vm)?.template?.suggested ?? 0); return 1; });
  fn("GetQuestLink", (vm) => {
    const found = entryAt(index(vm));
    vm.push(found?.template ? `|cffffff00|Hquest:${found.entry.questId}:${found.template.level}|h[${found.template.title}]|h|r` : undefined);
    return 1;
  });
  fn("GetQuestLogIndexByID", (vm) => {
    const id = index(vm);
    vm.pushNumber(rows().findIndex((each) => "entry" in each && each.entry.questId === id) + 1);
    return 1;
  });
  const headerNames = () => rows().flatMap((each) => ("header" in each ? [each.header] : []));
  fn("ExpandQuestHeader", (vm) => {
    const found = row(index(vm));
    for (const name of index(vm) === 0 ? headerNames() : found && "header" in found ? [found.header] : []) quests.collapse(name, false);
    return 0;
  });
  fn("CollapseQuestHeader", (vm) => {
    const found = row(index(vm));
    for (const name of index(vm) === 0 ? headerNames() : found && "header" in found ? [found.header] : []) quests.collapse(name, true);
    return 0;
  });
  let abandon: number | undefined;
  fn("SetAbandonQuest", () => { abandon = entryAt(quests.selected)?.entry.slot; return 0; });
  fn("GetAbandonQuestName", (vm) => {
    const found = quests.entries().find((entry) => entry.slot === abandon);
    vm.pushString(found ? quests.template(found.questId)?.title ?? "" : "");
    return 1;
  });
  fn("AbandonQuest", () => { if (abandon !== undefined) host.removeQuest(abandon); abandon = undefined; return 0; });
  fn("IsUnitOnQuest", (vm) => flag(vm, (vm.toString(2) ?? "").toLowerCase() === "player" && entryAt(index(vm)) !== undefined));
  fn("GetQuestGreenRange", (vm) => { const level = host.playerLevel(); vm.pushNumber(Math.max(0, level - greyLevel(level) - 1)); return 1; });
}

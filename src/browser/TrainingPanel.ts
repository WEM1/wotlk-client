// The training panel for Lord Marrowgar (a page element beside the game, like the language switch).
//
// It drives the server's training module (server/mod-wotlk-training, chat commands `.mgt …`) and
// coaches: a raid of player bots around the trainee's role, the way into the room, the fight started
// at the pull or shortly before Bone Storm or Bone Spike Graveyard (heroic rules on demand), stop,
// safe mode and auto-revive. Below, the tips for the role and the moment, and what the combat log
// says about the trainee: Saber Lash shared or taken alone, Coldflame and Bone Storm hits, impales,
// how fast spikes broke, and the hits that would have killed (the module's "lethal" reports).
//
// The module answers with addon whispers, prefix WTRAIN (CHAT_MSG_ADDON). The text here is
// browser-only English (docs/BROWSER-TEXT.md): the client has no words for a training mode. The
// spells' names in it are the client's own, from Spell.dbc in the selected locale.

import type { CombatLogEntry } from "../world/CombatLog.ts";

export interface TrainingHost {
  /** Sends a chat line as the player (the server reads `.mgt …` as a command). */
  say(text: string): void;
  /** The player's GUID as the combat log writes it ("0x…"). */
  playerGuid(): string;
  /** Every combat log entry, and every addon message; each returns its unsubscribe. */
  onCombatLog(listener: (entry: CombatLogEntry) => void): () => void;
  onAddon(listener: (prefix: string, text: string) => void): () => void;
  /** Spell names from the client's Spell.dbc in the selected locale. */
  spellNames(ids: number[]): Promise<Map<number, string>>;
  /** Opens the tactics editor (src/browser/PlaybookEditor.ts). */
  openTactics(): void;
}

type Role = "tank" | "dps" | "heal" | "watch";
type StartPoint = "pull" | "storm" | "spikes";

// Spell ids of the fight (each difficulty's own id where the server sends those).
const SABER_LASH = new Set([69055, 70814]);
const COLDFLAME = new Set([69146, 70823, 70824, 70825]);
const BONE_STORM = new Set([69075, 70834, 70835, 70836]);
const IMPALED = new Set([69065]);
const BONE_SPIKE_ENTRIES = new Set([36619, 38711, 38712]);

// The fight's spells by name, as the tips name them: Saber Lash, Coldflame (the line's damage), Bone
// Storm, Bone Spike Graveyard, Impaled. The names come from the client's Spell.dbc in the selected
// locale; the English ones stand until they are there.
const NAMED_SPELLS = { lash: 69055, coldflame: 69146, storm: 69076, graveyard: 69057, impaled: 69065 } as const;
type Names = Record<keyof typeof NAMED_SPELLS, string>;
const ENGLISH_NAMES: Names = { lash: "Saber Lash", coldflame: "Coldflame", storm: "Bone Storm", graveyard: "Bone Spike Graveyard", impaled: "Impaled" };

// The tips teach the fight as the owner's reference raid plays it (Rising Gods ICC 25, 17 Dec 2021,
// https://www.youtube.com/watch?v=VV0O787IMDk, Marrowgar 0:00-2:40, read frame by frame), with the
// established guides where it shows nothing (read 20 Nov 2026):
// - Warcraft Wiki, Lord Marrowgar (patch 3.3): https://warcraft.wiki.gg/wiki/Lord_Marrowgar
// - Warcraft Tavern, Lord Marrowgar (10): https://www.warcrafttavern.com/wotlk/guides/Lord-Marrowgar-10/
// - Noob to Boss, Lord Marrowgar: https://noobtoboss.com/lord-marrowgar-guide/
// The reference raid: the boss is held in the middle of the rune circle, the whole raid (casters and
// healers too) stacks in one group in his back inside his red ring, and stays stacked through Bone
// Storm while he whirls at the edges among a few players far out; spikes are killed in the stack.
// The bots play the same (mod-playerbots' Marrowgar strategy, server/patches/
// mod-playerbots-training.patch): tanks on a fixed spot 14 yards south of the circle's middle
// (-415, 2211), facing him away from the entrance; everyone else but the hunters in his back
// wherever he stands; during the storm the stack stays and two ranged stand at the left end seen from
// the entrance (ICC_LM_BONE_STORM_AT_POSITION, y 2179).
// Coldflame (AzerothCore's spell_marrowgar_coldflame, as the client's server plays it): it aims only
// at players outside his model, starts half his combat reach (10.1 yards) from his middle and steps
// out 5 yards at a time, 3 yards wide; within about 7 yards of his middle nothing burns. Tavern:
// "Melee avoid it by staying within the hitbox". The bots' stack stands about 4.6 yards in.
// From the guides: Saber Lash hits his target and the nearest ally in 10-player, so two tanks stack;
// it starts about 10 s after the pull and after each storm (EVENT_ENABLE_BONE_SLICE); Coldflame runs
// out in a straight line, step sideways; spikes die within 3 s, "Boned" fails at 8 s; in 10-player
// the storm charges the player farthest from him; heroic adds spikes during the storm and bleeds.
const TIPS: Record<Role, Record<StartPoint, string>> = {
  tank: {
    pull: "Pick him up at once and hold him in the middle of the rune circle, with you and your co-tank on the side away from the entrance, so he faces away from the raid that stacks in his back. Stand within a few yards of your co-tank: {lash} hits his target and the nearest player, and taken alone it is far worse. You have about 10 seconds after the pull before {lash} starts.",
    storm: "{storm}: he charges the player farthest from him and stops a few seconds at each. Stay on your spot with your co-tank; the hunters stand far out at the left end of the room (seen from the entrance), and the raid stays stacked where it stood. Move only to sidestep the {coldflame} he leaves in an X. When it ends you have about 10 seconds: take him back to the middle of the circle, facing away from the raid, before {lash} resumes.",
    spikes: "{graveyard} never hits his target or the player sharing {lash}, so with both tanks stacked it lands in the raid's stack. Keep him still in the middle, facing away from the raid, while the stack breaks the spikes. Never turn him toward the raid.",
  },
  dps: {
    pull: "Stack with the whole raid in his back, deep inside the red ring under him, within about 5 yards of his middle: casters and healers too, only the hunters stand farther out. {coldflame} aims only at players outside his ring and starts about 10 yards from his middle, so it never reaches the stack. If the tanks turn him, move with his back. Caught outside, step sideways out of {coldflame}, never along it.",
    storm: "{storm}: stay in the stack where it stands. Do not follow him and do not spread: the raid takes the storm together and is healed through it, while he whirls among the few players far out. Move only to sidestep {coldflame}. When the tanks have him again, stack in his back again. On heroic the spikes keep coming during the storm: break them anyway.",
    spikes: "{graveyard}: the spikes land in the stack. A player with {impaled} loses a tenth of their health every second until the spike breaks: everyone switches to it at once, where it stands. The guides want it dead within 3 seconds; the 'Boned' achievement fails at 8.",
  },
  // Watching: ten bots play it, the trainee looks on invisible and can fly (what to look for).
  watch: {
    pull: "Ten bots play it, you watch unseen and can fly. Look at the two tanks: they hold him in the middle of the rune circle, side by side in front of him so they share {lash}, facing him away from the raid. Everyone else stands in one stack in his back, deep inside the red ring: {coldflame} aims only at players outside it and starts about 10 yards from his middle, so it runs out past the stack toward the hunters.",
    storm: "Watch {storm}: the stack stays where it stands and is healed through it; he charges whoever is farthest from him, the hunters at the left end and the tanks on their spot, so he bounces across the room. When it ends, the tanks take him back to the middle within 10 seconds and the stack forms in his back again.",
    spikes: "Watch {graveyard}: the spikes land in the stack, never on the two tanks. The bots mark each spike and kill it where it stands, the guides want it dead within 3 seconds. The counters below show how fast they free everyone.",
  },
  heal: {
    pull: "Heal from inside the stack in his back, within about 5 yards of his middle, where {coldflame} never reaches: the whole raid stands together within your group heals. Keep both tanks topped up, {lash} hits them every second.",
    storm: "{storm} hits everyone every 2 seconds; stay in the stack and heal it through, it is easy to heal through together. Keep an eye on the players far out he whirls at. On heroic it hits much harder and leaves a bleed: use your raid cooldowns as it starts.",
    spikes: "Players with {impaled} come first: they lose a tenth of their health every second until their spike breaks. Keep them up, a heal over time on them as the spike lands helps.",
  },
};

const fill = (text: string, names: Names): string => text.replace(/\{(\w+)\}/g, (_, key: string) => names[key as keyof Names] ?? key);

const SOURCES: [string, string][] = [
  ["Reference raid (video)", "https://www.youtube.com/watch?v=VV0O787IMDk"],
  ["Warcraft Wiki", "https://warcraft.wiki.gg/wiki/Lord_Marrowgar"],
  ["Warcraft Tavern (10)", "https://www.warcrafttavern.com/wotlk/guides/Lord-Marrowgar-10/"],
  ["Noob to Boss", "https://noobtoboss.com/lord-marrowgar-guide/"],
];

const ERRORS: Record<string, string> = {
  "not-in-icc": "Go to Icecrown Citadel first (Go to Marrowgar).",
  "no-boss": "Lord Marrowgar is not near.",
  "unknown-role": "Unknown role.",
  "no-playerbots": "The server has no player bots.",
};

interface Stats {
  lethal: number; lastLethal: number;
  lashShared: number; lashAlone: number;
  coldflame: number; storm: number; worstStorm: number;
  impaled: number; freed: number; freedTimes: number[]; died: number;
}

const emptyStats = (): Stats => ({ lethal: 0, lastLethal: 0, lashShared: 0, lashAlone: 0, coldflame: 0, storm: 0, worstStorm: 0, impaled: 0, freed: 0, freedTimes: [], died: 0 });

/** Builds the panel and returns its disposer. */
export function installTrainingPanel(host: TrainingHost): () => void {
  const style = document.createElement("style");
  style.textContent = `
    #training-toggle { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); z-index: 3;
      font: 12px system-ui, sans-serif; padding: 3px 10px; cursor: pointer; color: #ffd200;
      background: rgba(0, 0, 0, 0.7); border: 1px solid #665; border-radius: 3px; }
    #training { position: fixed; top: 36px; left: 50%; transform: translateX(-50%); z-index: 3; width: 340px;
      max-width: calc(100vw - 32px); max-height: calc(100vh - 48px); overflow: auto; box-sizing: border-box;
      font: 12px/1.4 system-ui, sans-serif; color: #ddd; background: rgba(8, 8, 12, 0.88);
      border: 1px solid #665; border-radius: 4px; padding: 10px 12px; }
    #training h2 { font-size: 13px; margin: 0 0 8px; color: #ffd200; }
    #training .row { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; align-items: center; }
    #training .label { width: 100%; color: #aaa; font-size: 11px; margin-top: 4px; }
    #training button { font: inherit; padding: 3px 8px; cursor: pointer; color: #ddd; background: #222;
      border: 1px solid #555; border-radius: 3px; }
    #training button[aria-pressed="true"] { color: #ffd200; border-color: #ffd200; }
    #training button.primary { color: #fff; background: #3a2a10; border-color: #ffd200; }
    #training .tip { margin: 8px 0; padding: 6px 8px; background: rgba(255, 210, 0, 0.07); border-left: 2px solid #ffd200; }
    #training .sources { margin-top: 4px; font-size: 11px; color: #999; }
    #training .sources a { color: #9bd; }
    #training .status { color: #9c9; min-height: 1.4em; }
    #training .status.error { color: #e88; }
    #training table { width: 100%; border-collapse: collapse; margin-top: 4px; }
    #training td { padding: 1px 0; } #training td:last-child { text-align: right; color: #fff; }
  `;
  document.head.append(style);

  const toggle = document.createElement("button");
  toggle.id = "training-toggle";
  toggle.textContent = "Marrowgar training";
  const panel = document.createElement("div");
  panel.id = "training";
  panel.hidden = true;
  document.body.append(toggle, panel);

  let role: Role = "dps";
  let start: StartPoint = "pull";
  let heroic = false;
  let safe = true;
  let revive = true;
  let stats = emptyStats();
  let status = "";
  let statusError = false;
  let names: Names = { ...ENGLISH_NAMES };

  const button = (label: string, onClick: () => void, pressed?: boolean, primary = false): HTMLButtonElement => {
    const b = document.createElement("button");
    b.textContent = label;
    if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed));
    if (primary) b.className = "primary";
    b.addEventListener("click", onClick);
    return b;
  };
  const row = (label: string, ...children: HTMLElement[]): HTMLElement => {
    const r = document.createElement("div");
    r.className = "row";
    const l = document.createElement("div");
    l.className = "label";
    l.textContent = label;
    r.append(l, ...children);
    return r;
  };

  const render = () => {
    panel.replaceChildren();
    const title = document.createElement("h2");
    title.textContent = "Lord Marrowgar training";
    panel.append(title);
    panel.append(row("1. Your role and a raid of bots for the other places (or watch ten bots play it)",
      button("Tank", () => { role = "tank"; render(); }, role === "tank"),
      button("Damage", () => { role = "dps"; render(); }, role === "dps"),
      button("Healer", () => { role = "heal"; render(); }, role === "heal"),
      button("Watch (bots only)", () => { role = "watch"; render(); }, role === "watch"),
      button("Build raid", () => host.say(`.mgt raid ${role}`), undefined, true)));
    panel.append(row("2. Into the room", button("Go to Marrowgar", () => host.say(".mgt go"), undefined, true)));
    panel.append(row("3. Start the fight",
      button("From the pull", () => { start = "pull"; render(); }, start === "pull"),
      button(`Before ${names.storm}`, () => { start = "storm"; render(); }, start === "storm"),
      button(`Before ${names.graveyard}`, () => { start = "spikes"; render(); }, start === "spikes"),
      button("Heroic rules", () => { heroic = !heroic; render(); }, heroic),
      button("Start", () => { stats = emptyStats(); render(); host.say(`.mgt fight ${start}${heroic ? " hc" : ""}`); }, undefined, true),
      button("Stop", () => host.say(".mgt stop"))));
    panel.append(row("Tactics: show how the bots should play it", button("Edit tactics", () => host.openTactics(), undefined, true)));
    panel.append(row("Options",
      button("Safe mode", () => host.say(`.mgt safe ${safe ? "off" : "on"}`), safe),
      button("Auto-revive", () => host.say(`.mgt revive ${revive ? "off" : "on"}`), revive)));
    const tip = document.createElement("div");
    tip.className = "tip";
    tip.textContent = fill(TIPS[role][start], names);
    const sources = document.createElement("div");
    sources.className = "sources";
    sources.append("As played in: ");
    SOURCES.forEach(([label, url], i) => {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = label;
      sources.append(...(i > 0 ? [", ", link] : [link]));
    });
    tip.append(sources);
    panel.append(tip);
    const line = document.createElement("div");
    line.className = statusError ? "status error" : "status";
    line.textContent = status;
    panel.append(line);
    const table = document.createElement("table");
    const average = stats.freedTimes.length ? (stats.freedTimes.reduce((a, b) => a + b, 0) / stats.freedTimes.length).toFixed(1) + " s" : "–";
    const rows: [string, string][] = [
      ["Hits that would have killed you", stats.lethal ? `${stats.lethal} (last ${stats.lastLethal.toLocaleString("en")})` : "0"],
      [`${names.lash} on you: shared / alone`, `${stats.lashShared} / ${stats.lashAlone}`],
      [`${names.coldflame} ticks on you`, String(stats.coldflame)],
      [`${names.storm} hits on you (worst)`, stats.storm ? `${stats.storm} (${stats.worstStorm.toLocaleString("en")})` : "0"],
      ["Players impaled / freed / died impaled", `${stats.impaled} / ${stats.freed} / ${stats.died}`],
      ["Average time to free an impaled player (goal: 3 s)", average],
      ["Freed within 8 s ('Boned')", stats.freedTimes.length ? `${stats.freedTimes.filter((t) => t <= 8).length} of ${stats.freedTimes.length + stats.died}` : "–"],
    ];
    for (const [name, value] of rows) {
      const tr = document.createElement("tr");
      const a = document.createElement("td"), b = document.createElement("td");
      a.textContent = name;
      b.textContent = value;
      tr.append(a, b);
      table.append(tr);
    }
    panel.append(table);
  };

  toggle.addEventListener("click", () => { panel.hidden = !panel.hidden; if (!panel.hidden) render(); });
  // Keys typed into the panel are not the game's.
  panel.addEventListener("keydown", (event) => event.stopPropagation());

  const setStatus = (text: string, error = false) => { status = text; statusError = error; if (!panel.hidden) render(); };

  // The module's answers.
  const offAddon = host.onAddon((prefix, text) => {
    if (prefix !== "WTRAIN") return;
    const [kind, ...rest] = text.split(" ");
    switch (kind) {
      case "go": setStatus("In Marrowgar's room."); break;
      case "raid": setStatus(rest[0] === "ready" ? `Raid ready: ${rest[1]} bots.` : `Bots for a ${rest[0]} raid are on their way…`); break;
      case "state": setStatus(`Fight started (${rest[0] === "storm" ? `before ${names.storm}` : rest[0] === "spikes" ? `before ${names.graveyard}` : "from the pull"}${rest[1] === "1" ? ", heroic rules" : ""}).`); break;
      case "stop": setStatus("Stopped: the boss is back, everyone is up."); break;
      case "safe": safe = rest[0] === "1"; setStatus(safe ? "Safe mode on: you cannot die." : "Safe mode off."); break;
      case "revive": revive = rest[0] === "1"; setStatus(revive ? "Auto-revive on." : "Auto-revive off."); break;
      case "spectate": setStatus(rest[0] === "1" ? "You watch: invisible, in game master mode, able to fly." : "You play your role again."); break;
      case "lethal": stats.lethal++; stats.lastLethal = Number(rest[1]); setStatus(`That hit (${Number(rest[1]).toLocaleString("en")}) would have killed you.`, true); break;
      case "error": setStatus(ERRORS[rest[0] ?? ""] ?? text, true); break;
    }
  });

  // The combat log, read for the trainee and the impaled.
  const lashes = new Map<number, { me: boolean; count: number }>();
  const impaledSince = new Map<string, number>();
  const entryOf = (guid: string) => parseInt(guid.slice(6, 12), 16);
  const offLog = host.onCombatLog((entry) => {
    const me = host.playerGuid();
    const spell = typeof entry.params[0] === "number" ? entry.params[0] : 0;
    const amount = typeof entry.params[3] === "number" ? entry.params[3] : 0;
    let changed = false;
    if ((entry.event === "SPELL_DAMAGE" || entry.event === "SPELL_MISSED") && SABER_LASH.has(spell)) {
      // One lash: the entries of one cast share their timestamp.
      const key = Math.round(entry.timestamp * 10);
      const lash = lashes.get(key) ?? { me: false, count: 0 };
      lash.count++;
      lash.me ||= entry.dest.guid === me;
      lashes.set(key, lash);
      setTimeout(() => {
        const done = lashes.get(key);
        if (!done) return;
        lashes.delete(key);
        if (done.me) { if (done.count > 1) stats.lashShared++; else stats.lashAlone++; if (!panel.hidden) render(); }
      }, 300);
    } else if (entry.event === "SPELL_PERIODIC_DAMAGE" && COLDFLAME.has(spell) && entry.dest.guid === me) {
      stats.coldflame++; changed = true;
    } else if (entry.event === "SPELL_DAMAGE" && COLDFLAME.has(spell) && entry.dest.guid === me) {
      stats.coldflame++; changed = true;
    } else if (entry.event === "SPELL_DAMAGE" && BONE_STORM.has(spell) && entry.dest.guid === me) {
      stats.storm++; stats.worstStorm = Math.max(stats.worstStorm, amount); changed = true;
    } else if (entry.event === "SPELL_AURA_APPLIED" && IMPALED.has(spell)) {
      stats.impaled++; impaledSince.set(entry.dest.guid, entry.timestamp); changed = true;
    } else if (entry.event === "SPELL_AURA_REMOVED" && IMPALED.has(spell)) {
      const since = impaledSince.get(entry.dest.guid);
      impaledSince.delete(entry.dest.guid);
      if (since !== undefined) { stats.freed++; stats.freedTimes.push(entry.timestamp - since); changed = true; }
    } else if (entry.event === "UNIT_DIED" && impaledSince.has(entry.dest.guid)) {
      impaledSince.delete(entry.dest.guid);
      stats.died++; changed = true;
    } else if (entry.event === "UNIT_DIED" && BONE_SPIKE_ENTRIES.has(entryOf(entry.dest.guid))) {
      changed = true;
    }
    if (changed && !panel.hidden) render();
  });

  // The spells' names in the client's language.
  let disposed = false;
  host.spellNames(Object.values(NAMED_SPELLS)).then((found) => {
    if (disposed) return;
    for (const key of Object.keys(NAMED_SPELLS) as (keyof Names)[]) {
      const name = found.get(NAMED_SPELLS[key]);
      if (name) names[key] = name;
    }
    if (!panel.hidden) render();
  }, () => undefined);

  return () => { disposed = true; offAddon(); offLog(); toggle.remove(); panel.remove(); style.remove(); };
}

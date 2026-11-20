# Night report (19 Nov 2026)

Work done while the owner was away. Nothing is committed; everything is in the working tree.
Every item was checked in the running browser against the local AzerothCore with the agent tools,
plus tests, unless it says otherwise.

**In one paragraph.** Milestone 1 is closed. The browser client now runs the 3D world: terrain,
buildings, trees, water, the client's own light, fog and sky by time of day; units and characters
with their equipment and weapons; walking, jumping, collision with buildings and doodads. On top of
the client's own interface it plays the first quest of Northshire end to end: targeting, the unit
tooltip, names and quest markers over heads, melee and spells with the combat log, auras, loot,
gossip, the quest frames and log, vendors (buy, sell, buy back), the class trainer, death, release
and the spirit healer, floating combat text, the minimap and the world map. Later in the night:
melee swings and the ready stance, spell visuals (kits, particles, missiles, aura effects, ground
areas), the loading screen with tips, the ghost's grey world with the corpse to run back to, area
triggers, threat lists with the frames' threat glow, unit portraits, nameplates with the target's
cast bar, and channels. Frames take 5–9 ms. 156 tests (154 pass, 2 live ones skipped); the
deDE/enGB text check passes. The open questions for you are at the end ("Still yours to decide", "To measure in the
native client").

## Morning (21 Nov): Marrowgar training with player bots: how to use it

**Start it.** The server runs the training build since tonight (see "Server" below). Log in, enter
the world, and click **Marrowgar training** at the top of the page. In the panel:

1. Pick your role (Tank, Damage, Healer) and **Build raid**: nine player bots join (mod-playerbots),
   level 80 in epic gear, with specs for a ten-player raid around your role (two tanks, two healers,
   six damage dealers). Takes about 10 s; the panel says "Raid ready: 9 bots".
2. **Go to Marrowgar**: you into his room, the bots follow a few seconds later.
3. Pick the start: **From the pull**, **Before Bone Storm** or **Before Bone Spikes** (that mechanic
   comes about 5 s after the pull, then the fight runs on the original timers), optionally **Heroic
   rules** (spikes also during Bone Storm), and **Start**. **Stop** resets the boss and revives
   everyone; Start again for the next try.
4. **Safe mode** (on): a hit that would kill you takes nothing and the panel says so with its
   amount. **Auto-revive** (on): whoever falls (you or a bot) gets up after 6 s.

Below the buttons: the tip for your role at that moment, and counters from the combat log (hits
that would have killed you, Saber Lash on you shared or alone, Coldflame ticks and Bone Storm hits on
you, players impaled, freed, died impaled, and the average time to free one). The same commands work
in the chat: `.mgt raid tank|dps|heal`, `.mgt go`, `.mgt fight [pull|storm|spikes] [hc]`, `.mgt stop`,
`.mgt safe on|off`, `.mgt revive on|off`.

**Checked live tonight** (Webtest as damage dealer, bots for the rest): the raid builds and comes
along, the pull, Bone Storm right after the start, Coldflame, Bone Spikes with bots impaled and
freed by the bots (3.1 s on average), Saber Lash, the yells in German, the panel's counters and
safe mode. 265 tests: 263 pass, 2 live ones skipped.

**Server.** The training needs AzerothCore's playerbot fork (liyunfan1223/azerothcore-wotlk, branch
Playerbot, 13 Nov 2026) with mod-playerbots, mod-ale (as before) and our module
`server/mod-wotlk-training`. `server/build.sh` builds the images (`wotlk-web/ac-worldserver`,
`ac-authserver`, `ac-db-import`, tag `training`), `server/up.sh` runs them in the existing compose
project with our own copy of the configuration (`server/runtime/`, git-ignored: it holds the
database passwords; F:\wotlk-browser is read, not changed). What changed on the server:
- The three databases were backed up first: `server/backup/*-20261120-0215.sql.gz`.
- The fork's database updates ran (82 queries), among them `2026_10_15_00`, which stores
  `account.locale` as a name ("deDE"); that is why the authserver also runs from the fork (the old
  one wrote "3" and the boss yelled in English until it was replaced).
- A new database `acore_playerbots`, filled by mod-playerbots itself. Ten bot accounts (RNDBOT…)
  with characters were created for the addclass pool. Random bots are off (none roam the world).
- Webtest and Webzwei are level 80 now (ICC's entry needs it; `.character level`).
- Back to the old server: `server/up.sh --original`, and restore the backups (the fork's updates are
  not undone by switching the images back).

**The module's boss** is AzerothCore's boss_lord_marrowgar copied with three differences only: the
start point, the heroic rule on normal, and that a kill or a wipe does not end the encounter (the
boss comes back). Once an instance has a training session he keeps that AI, idle between runs.

**Morning fix: Start brings a dead Marrowgar back.** After a kill, Start answered "no boss". The
playerbot fork takes a dead creature off the map and builds a new one when it respawns
(`Creature::Respawn` outside compatibility mode, `Map::ProcessCreatureRespawn`), so the module's
search near the player found nothing. A spawn bound to a DONE encounter also stays down for good
(`InstanceScript::IsBossSpawnDone`). The DONE came from a kill with AzerothCore's own AI: Stop
installed it again, and a respawned boss had it too. Now:
- the boss is found by his spawn on the map;
- Start and Stop set a DONE encounter back to FAIL and force the respawn, then Start waits for the
  new boss (half a second at a time, up to ten seconds) and pulls;
- Stop leaves the training AI on (idle);
- a respawned boss in a training instance gets the training AI on his first update.

Checked live: with the boss saved as done and gone, Start revived him (`mgt: boss revived`) and
pulled him. The same worked after a kill during a run. A boss that respawned by himself got the
training AI, and his kill left the encounter at FAIL (2), not DONE (3).

**Client work tonight:** CHAT_MSG_ADDON (0x50a0a0) for add-on messages, a combat log listener list,
IsCurrentSpell (0x541500 / 0x806030), passengers drawn on their vehicle seat (seat attachment table
0xa2d3f0, transform 0x7490f0: an impaled player now hangs on the spike, measured 3.6 yards up; a
close-up screenshot is still to take), the training panel (`src/browser/TrainingPanel.ts`, its
texts listed in BROWSER-TEXT.md).

**A crash to watch.** The world server crashed twice tonight: once when `.mgt go` teleported the
bots directly (replaced: they come through mod-playerbots' own summon now), once after a run around
`.mgt stop` that I could not reproduce in three tries afterwards (a long fight, a stop while a bot was
impaled). It runs **under gdb** since then (`server/debug/`: the training image plus gdb, started
with `docker compose … -f server/debug/docker-compose.gdb.yml`); a crash prints its backtrace in
`docker logs wotlk-browser-ac-worldserver` (search "received signal"). `server/up.sh` runs it
without gdb again.

**Third crash (morning, with a backtrace):** "Build raid" → `addclass` → a bot logging in
(`PlayerbotHolder::HandlePlayerBotLoginCallback` → `Player::LoadFromDB` → `_LoadTalents` →
`addTalent(12666)` → `CastSpell` → `Unit::_AddAura` → `_RemoveNoStackAurasDueToAura` →
`IsHighestExclusiveAuraEffect`, Unit.cpp:4375). It is a SIGSEGV on an aura effect of the loading
bot's SPELL_AURA_ADD_PCT_MODIFIER list (Improved Thunder Clap rank 3 on the protection warrior).

**Cause, in the training module after all (fixed):** before adding bots, `.mgt raid` removed the
group's offline members through one `Group*`. `Group::RemoveMember` disbands the group when it
falls below two members and deletes it (`Disband` → `ForcedDisband` → `delete this`, Group.cpp).
The loop kept removing through the freed pointer. That corrupted the heap, and the next object
allocated there, a bot logging in, crashed far away in its aura lists. This happens after every
server restart (the bots are then offline members), so it was most likely last night's
unexplained crash too. The loop now looks the group up for each removal and stops when it is gone.

**Found with it:** with no group at the start, only one of nine bots joined. mod-playerbots'
`GroupInviteOperation` does not always add them. `PrepareBots` now gathers the master's logged-in
bots (PlayerbotMgr's list) into his group itself, made a raid first.

Checked live after a restart: a party of Webtest and one offline bot (the disband case). Build raid
gave a 10/10 raid, all connected, without a crash, and a run (go, storm start, stop) followed.

**Stop did not stop the fight (fixed).** The raid tab showed several members in red, which means
dead. After Stop the bots fought on: a playerbot attacks what is in reach. The boss stood at 45 %,
everyone was in combat, and the Coldflame still on the ground killed the members just revived. Now:
- Stop despawns Coldflame and the Bone Spikes (36672, 36619, 38711, 38712);
- between runs the boss is idle: `SetIsCombatDisallowed` (`CombatManager::CanBeginCombat` checks
  it; immunity alone did not stop the bots from beginning combat again), immune to players, passive,
  evading home;
- the idle state starts as soon as `.mgt go` has brought the trainee in, so the bots cannot pull
  him before the first start;
- a start lifts it.

Checked live: 20 s after Stop nobody is in combat or dead, and the boss is back at his spawn
(-401.4, 2211.1). The next start (spikes) pulled again.

**The boss turned round in Bone Storm (client, fixed).** In the storm the server turns him every 5 s
as he throws Coldflame in an X: his facing went -45° ↔ 135°, measured. The native client hides that,
because he whirls the whole storm: Bone Storm's aura (69076, SpellVisual 7428) has state kit 6464
with animation 126. Ours played an aura's state kit animation once, and not while the unit moved.
Now a state kit's animation holds while its aura lasts (Wow.exe 0x73b30d, benilla-wotlk
`StateKitAnims`) and plays over walking. Checked live: during the storm the boss held 126
("state:69076") until the aura went, then his swings came back.

**Watching ten bots (owner, 20 Nov: "mache mich erstmal nur zum unsichtbaren Spectator ...", done).**
- **Panel:** the role "Watch (bots only)" (`.mgt raid watch`) builds a raid of ten bots (two tanks,
  two healers, six damage dealers).
- **The trainee becomes a spectator:** game master mode (the boss, Bone Storm and the instance's
  player limit leave him out), invisible to others (`SetGMVisible(false)`) and able to fly
  (`SetCanFly`). Another role turns it off.
- **Tips:** for watching, they say what to look for at each start point.

Checked live:
- 11 in the raid (ten bots and Webtest);
- `.mgt go` brought all ten into the room;
- Start pulled on Durgur;
- the bots fought in the stack while Webtest stood out of combat.

**Camera distance (done).** The client's own slider stops at factor 2 (`cameraDistanceMaxFactor`
1–2 in InterfaceOptionsPanels.lua, 30 yards); the native client goes further with `/console`.
ConsoleExec (Wow.exe 0x608270 → 0x7658a0) was missing; it now sets a CVar from `name value`.
Checked live: `/console cameraDistanceMaxFactor 3.3` → zoom out to 49.5 yards (the cap is 50).

**Run log and monitor (owner: "put actually good logging into all this and check all this stuff
constantly").**

What it records:
- **Each second (`mgt-tick`):** the module logs the boss (place, facing, health, Bone Storm, target,
  distance from the circle's middle) and every raid member (role, place, distance and angle to the
  boss, distance to the stack spot, moving, health, impaled, dead, Coldflame hits, and the bot's
  last action and its age).
- **Last action:** the playerbots patch now also records it (`Engine::lastExecuted`).
- **Anomalies (`mgt-anomaly`):** a stack member away for 2 s, a tank off its spot, the boss off the
  middle, Coldflame in the stack, a hunter off its side, deaths. They count only once the boss
  stands and the stack has had 10 s after a storm.
- **The monitor (`tools/training-monitor.ts`):** it follows the log and summarises each run (see
  AGENTS.md).

Three runs of 75–80 s with ten bots, before and after each change:

| | stack away | Coldflame in the stack | stack spread |
| --- | --- | --- | --- |
| first run | 32 | 10 | — |
| stack 4.6 yd from his middle | 8 | 1 | 2.3 yd |
| stack by the tank's direction | 0 | 0 | 2.2 yd |

What it found and what changed:
- **Coldflame:** it aims only at players outside his model, starts 10.1 yd out, and burns 3 yd wide
  (AzerothCore's spell_marrowgar_coldflame, SpellInfoCorrections). The stack now stands 4.6 yd from
  his middle, deep in the hitbox.
- **The hunters:** they were behind him, so every Coldflame line ran through the stack and the
  tanks. They now stand at his side, his reach + 12 yd out (nearer they turned to melee).
- **The stack ran round him:** the Coldflame script turns him to each target every 5 s
  (`SetOrientation`), and the stack followed his facing. "His back" and "his side" now come from
  the tank's direction to him.

Left over, shown by the monitor:
- the hunter still runs into melee at times (raptor strike, probably to a spike in the stack);
- the warrior tank once leaves his spot with Charge;
- pets (water elemental, treants, ghoul, felhunter, the hunter's pet) stand where Coldflame burns.
  The server's pet AI moves them, not the stack logic.

**Bots still running about (owner: "irgendwie laufen die teilweise immer noch voll random rum").**
The run log broken down by phase showed two drivers:
- **Through Bone Storm:** tanks and melee chased him (`reach melee`, `set behind`).
- **In the stack:** casters and healers fled, because they stand inside his model and playerbots
  calls that "too close for spells"; the stack logic then pulled them back.

An `IccMarrowgarMultiplier` (in the patch, as playerbots does for Lady Deathwhisper) now blocks
flee, follow and formation moves during the fight, chasing him during the storm, and hunters
walking into melee. Avoiding Coldflame stays.

Share of member-seconds spent moving, one run each:

| phase | before | after |
| --- | --- | --- |
| settled | 18 % | 10 % |
| storm | 41 % | 16 % |
| after storm | 72 % | 37 % |

Stack spread is now 1.7 yd. New in that run: the tanks stood 7–8 yd off their spot, and the hunter
still ran to spikes.

The pattern: every fix fights playerbots' generic movement (flee, follow, formation, reach,
set behind) with per-boss exceptions, and each boss will need them again. The owner asked whether
to build smarter bots instead.

**The tactics editor (owner: "gib mir einen einfachen und guten Weg, dir für jeden Boss genau zeigen
zu können, wie ich ihn taktisch spielen will").** Opened from the training panel ("Edit tactics"):
- **The map:** the boss room from above, its floor sampled from the client's world, with the boss
  (his reach ring, a line to his tank) and the raid live.
- **Per phase and role:** where the role stands, as a fixed spot in the room, relative to the boss
  (yards and degrees from the way he faces his tank, so it follows him), staying put, or the same
  as another role or phase.
- **Setting a place:** click the map, or fly there as the spectator and press "Use my position".
- **Notes:** per role and per phase, for what the owner wants.
- **Saving:** to `server/playbooks/<boss>.json` through the dev server (GET and POST
  `/__playbook/<boss>` in vite.config.ts).

`server/playbooks/marrowgar.json` holds the current plan (the reference video and the guides).

Checked live: the editor opens in the room with the map, the plan and the raid. A click placed the
hunter at "boss, 30 yd, 90°" (his left while he faces south to the tanks) and Save wrote the file;
the test change is undone.

**The bots follow the playbook (owner: "Yes, do it").** This holds for every boss, not only
Marrowgar:
- **mod-playerbots** (`server/patches/mod-playerbots-training.patch`, new `src/Ai/Training`) has a
  strategy "wotlk training". While a run owns a bot, a trigger and action ("wotlk training move",
  ACTION_RAID + 10) take it to the place the training module gives. A multiplier holds its own
  movement: flee, follow, formation and set behind, reach, the ICC Marrowgar positioning, and spells
  that move the caster (Charge, leaps, Blink: found by their Spell.dbc effect). Avoiding ground
  effects stays, and so do fighting, healing and targeting.
- **The module** reads the playbook (`server/playbooks/<boss>.json`, mounted read-only into the
  world server, read again when it changes, with a small JSON reader in `src/Json.h`, since
  boost::property_tree's JSON parser does not build under the core's BOOST_BIND_NO_PLACEHOLDERS). It
  finds the phase (Bone Storm aura, a living spike, else normal), each bot's role (tank, healer,
  hunter, melee, ranged by spec, and bait for the storm's targets) and its place: fixed, relative to
  the boss (from his tank's direction, mirrored where that side is no floor), stay, or same as
  another role or phase. A hazard (`"hazards": [36672]`, Coldflame) by the spot loosens the leash so
  the bot can step out.
- **The run log** checks against the plan: an `off-plan` anomaly carries the role, phase, mode and
  how far off.

Checked live, ten bots, 90 s run from the pull:

| | before (hard-coded strategy) | playbook control |
| --- | --- | --- |
| off-plan / off-spot anomalies | tanks 59, hunter 20 | hunter 6, others 0 |
| moving once he stands | 10 % | 9 % (mostly turning to face) |
| moving in Bone Storm | 16 % | 12 % |
| Coldflame on the stack outside the storm | — | 0 |

The plan reloads live: a change saved through the editor's endpoint gave a new
`mgt-playbook loaded` line a second later, and so did undoing it.

Left over:
- after the storm the hunter walks a straight line from the storm spot to his side spot, through
  the boss, hitting with melee on the way;
- a 1–2 tick Coldflame burst on the stack at the moment of `.mgt stop` (seen once);
- the phase detection is Marrowgar's own code (the next boss needs its phases named there).

**The tactics editor can do it all (owner: "muss die Möglichkeit bestehen, dass ich auch sowas wie den
zweiten Bait platzieren kann ... der ganze Taktik-Editor sollte super gut nutzbar sein, um ALLES
machen zu können").** Playbook version 2:
- **Slots instead of fixed roles.** Named places the owner makes ("Main tank", "Off tank",
  "Bait 1", "Bait 2", "Melee"). Each says who fills it: a role, optionally only the n-th of that
  role, a class, or a player by name. A bot takes the first slot in the list that wants it.
- **Phases bound to triggers.** The owner makes and orders them; the first whose trigger holds is
  played. The triggers are the boss's own (`TriggerHolds`): pull, storm, after-storm, spikes,
  normal. The playbook lists them for the editor.
- **Placements.** Fixed, relative to the boss, stay, as another slot, as in another phase, and new
  **spread**: a slot's players evenly on a circle round a spot or round a point by the boss.
- **The editor.** Drag markers; click to place; wheel or buttons to zoom. Phases and slots can be
  added, renamed, moved, duplicated and deleted. Who-rules, notes everywhere, Undo (100 steps).
  Markers carry the slots that borrow them ("Bait 1, Hunters"). The raid shows live in its slots'
  colours with names.
- **Who is where.** The server tells the editor who fills which slot: on `.mgt slots` (sent when
  the editor opens), at go and start, after a plan is saved, and every 5 s of a run.
- **Version 1 plans** are read as well; both the server and the editor turn roles into slots.

Checked live, ten bots, run started before Bone Storm:
- mid-storm the server's plan had Yegos as "Bait 2" on his own spot (3.4 yd off while arriving)
  and Ocnan as "Bait 1" on his;
- the stack stayed, and Durgur and Zalnatol held as main and off tank;
- the editor listed the slots with their counts and "Now in this slot: Yegos";
- dragging Bait 2 moved it, and Undo put it back.

Not checked live: spread (built on the server and in the editor, but no slot of the current plan
uses it), and a new phase with the after-storm trigger.

**Bone Storm baiting as the owner plays it (20 Nov).** In the owner's words: in normal mode the
two tanks bait. Shortly before the cast the off tank runs right to a bait spot; once the storm has
started the main tank goes left to the other. In heroic the first bait is a hunter, who leaps out
of the charge with Disengage, so the off tank need not leave the main tank alone early. The off
tank then takes that spot. Hunters go into the middle early enough not to draw a charge. The new
pieces, all in the playbook and the editor:
- **Timed triggers**, read from the training AI:
  - `storm-soon`: the phase's "seconds before" the Bone Storm cast, and the cast itself. The time
    comes from `EventMap::GetTimeUntilEvent(EVENT_WARN_BONE_STORM)`. An overdue event counts as 0:
    it waits while he casts, and a negative time had made the phase flicker.
  - `storm-cast`: he is casting the storm.
  - `storm-first`: the storm aura is on and no charge has arrived yet. Charges are counted in
    `MovementInform` id 1337.
- **Phase mode**: normal only, heroic only, or both. Heroic means the map's difficulty or the
  run's heroic rules.
- **Reaction "Disengage out of his charge"**: once the charging boss is a set number of yards from
  the slot's player, the hunter is turned to him and casts Disengage (781).
  - Disengage leaps back from the caster's own orientation (`Unit::JumpTo`), so the server-side
    orientation is set first.
  - A shot in progress is interrupted first, because it blocks the cast.
- **Drawing him back to the middle** (a tank spot's "with his aggro, walks him back to the middle
  once"). This builds the owner's note "take him back to the middle within 10 s after the storm".
  - The boss walks towards a tank beyond his melee range and stops at the sum of the two hitboxes
    from it: 20.25 yd is his combat reach, see `ChaseMovementGenerator`. So the tank stands that far
    past the middle, on the side away from him.
  - It begins when he stands more than 10 yd off (settable) and is a single walk; none follows for
    15 s. The owner rejected re-aiming until he stands perfectly: "das würde so niemals in echt
    passieren".
- **Tolerance per placement**: "moves only when more than N yd off its spot".
- **Plan in words** under each phase in the editor: one line per slot.
- **Logs**: every charge's target and distance (`mgt-charge`) and every reaction (`mgt-react`),
  with the cast result. The monitor prints the phase order, the charges and the reactions per run.
- **Plan** (`server/playbooks/marrowgar.json`): "right" and "left" are taken from the tanks' view
  (facing the boss, east): right is the south spot (-390, 2179.3), left the owner's north spot
  (-398.4, 2247). The phases are:
  1. "Bone Storm, first charge (heroic)";
  2. "Bone Storm";
  3. "Before Bone Storm (normal)";
  4. "Before Bone Storm (heroic)";
  5. "Normal".

Checked live, ten bots, `training-monitor`:
- **NH**:
  - storm-soon at t43, and the off tank Zalnatol ran right;
  - charge 1 went to him (52 yd), then the main tank Durgur went left;
  - the charges alternated Durgur, Zalnatol, Durgur at 68 yd.
- **HC (last run)**:
  - storm-soon at t44, and the hunter Ocnan went to the right spot;
  - charge 1 went to him (34 yd), and he disengaged once at 9.9 yd;
  - then the tanks alternated (63/66/66 yd);
  - after the storm, one walk brought the boss back (middle+1 from t78), with no second off the
    middle.
- Before the hold, the boss stayed 19–24 yd off the middle after the storm and after a death knight
  pulled him.
- The stack's spot behind him could be off the floor by the room's edge; straight behind mirrors
  onto itself. Such a bot had no plan. It now comes nearer to him, at worst his own middle.

Also fixed: a raid built while the trainee is already in the citadel brought new bots only with
`.mgt go`; they stayed in their start zones. The raid now summons the bots on another map once it
is ready. Not checked live: all bots were already in the citadel.

Still open:
- Coldflame hits the stack in the pull's first 15 s, from a line he cast while still walking into
  place (seen before these changes too).
- "Left" and "right" may be meant from the raid's view: the editor swaps them by dragging.

**Review of the base, and step 1: only the plan moves a bot (owner: "Yes, start step 1").** The
owner was unsure whether the base is right; a Fable review weighed it (I checked its main claims in
the code). Verdict: keep mod-playerbots as the bots' body (rotations, healing, threat, gear), but let
our layer alone direct them. The three faults it found:
- we blocked six named movement actions, while mod-playerbots has hundreds that can move a bot and
  its ICC strategy stays on;
- every bot works out the phase and its spot by itself, about every 100 ms, with no memory;
- boss knowledge is compiled per boss.

The planned steps:
1. default-deny movement;
2. one director per raid per tick, with triggers from generic server hooks (spell cast starts,
   auras, spawns);
3. the stock boss scripts instead of our copy (the boss's events are protected, `CreatureAI.h:73`:
   one accessor in the core).

The playbook later needs debuff-driven slots, kill orders, interrupts and taunts for the rest of ICC.

Step 1 is built:
- **The gate.** `MovementAction::IsMovingAllowed` (mod-playerbots) asks
  `WotlkTraining::MayMove(bot, action name)`. During a run only "wotlk training move" and the
  playbook's `allow` list (default and current: "avoid aoe") may move a bot.
  - Every walking primitive passes through the gate: `MoveTo`, `ChaseTo`, `JumpTo`, `ReachCombatTo`,
    `Flee`.
  - So the raid strategies' attack actions still mark and pick targets (the spike marking), but
    cannot walk.
  - The ICC positioning actions all derive from `AttackAction`; skipping that whole subtree would
    have let them through.
- **The multiplier.** A movement action that is not allowed is not chosen at all, unless it is an
  attack action. Blink back and spells that move the caster wait, as before.
- **Our ICC Marrowgar edits are gone**: the stack and hunter spots, `StayInStack`,
  `IccMarrowgarMultiplier`, and the changed tank and middle positions. `src/Ai/Raid/ICC` is
  mod-playerbots' own again.
- **The editor** has the allow list at the top: "Bots move only by this plan, and by themselves
  only for …".

Checked live, a full NH and a full HC pull, ten bots:
- both played the owner's storm order (HC: Disengage once at 9.9 yd);
- the boss died or reached 8 %;
- melee still swing, and spikes were marked and killed.
- Movement: whatever moves a bot now is the plan's move or avoid aoe.
- Off-spot seconds for the stack: 13 and 15 per run, almost all in the ~12 s after Bone Storm. That
  is the plan itself: the stack's spot is behind the boss, so it follows him while the tank draws him
  back to the middle. Whether they should instead go straight to their spot is the owner's call.
- The monitor's "moving because of" column names each bot's last action, not what moved it.

**The boss's spot is the owner's (owner: following the boss is good; spotted right at the pull, he
stays where he is and does not stand so far inside the room).** The stack keeps following him. The
spot the tanks hold him on (the playbook's `middle`, until now fixed at his spawn -401.4, 2211.1) is
now set in the editor:
- **The marker:** a red diamond "Boss spot" on the map that can be dragged.
- **Fields:** x and y, and "Here: his position now".
- **Tank spots move with it:** the fixed tank spots that hold him there ("walks him back") move by the
  same amount. The map's view keeps its own centre.
- **Server:** the drag back after the storm and the run log's "off the middle" (`middleOff`,
  `boss-off-middle`) use the playbook's spot (`BossSpot()`) instead of a constant.

Checked:
- dragging the diamond 10 yd towards the entrance moved the main tank's spot from -415 to -404.9;
- Undo restored both, and the file on disk was not changed;
- a short pull logged `middleOff` equal to the distance from the playbook's spot.

Where the spot belongs is the owner's to place: the owner has since set it to -410.8, 2211.3, with the tank spot following to -424.4.

**Every start begins right (owner: "egal von wo man startet und welche Phase, die Ausgangssituation
sollte gut sein").**
- **Pull start.**
  - Everyone stands at the gate: rows of five outside the room's door. The door is game object
    201857, at -338.1, 2211.5; the playbook's `entrance` is now -331, 2211.1.
  - The boss waits idle on his spot, facing the gate.
  - A 10 s countdown shows in the client's raid warning frame. 3.3.5a has no countdown frame of its
    own, so raids counted down this way; the numbers are language-free and come from the raid leader.
  - During the countdown the main tank walks to his pull spot: new placement mode "Just outside his
    aggro range (pull)".
    - Range: `Creature::GetAggroRange` measured centre to centre (`Creature.cpp:1952`), 23 yd for him
      against level 80, plus half a yard.
    - Direction: on the line from his spot to the gate.
  - At 0 the tank taunts (Hand of Reckoning, Taunt, Dark Command or Growl), and the boss walks to the
    sum of their hitboxes from him: `ChaseMovementGenerator` cuts its path to 22.25 yd, so he steps
    about a yard onto his spot.
  - If the tank is still a step short (after a run that ended elsewhere), the taunt waits for him for
    up to 3 s; the raid waits at the gate until then.
  - A trainee who plays the main tank pulls himself.
- **Later starts (Bone Storm, spikes).**
  - The boss stands on his spot facing his tanks.
  - Everyone stands on their spot of the phase that holds at that moment, for a 3 s countdown.
  - A Bone Storm start counts as "storm-soon" already. In NH the off tank is on the right bait spot; in
    HC the hunter is.
- **Playbook.**
  - New phases: "Before the pull" (trigger `countdown`) and "Pull" (trigger `pull`, its first 2 s:
    the main tank lets him come).
  - `pull` now counts only once he is in combat, and its length is settable.
- **Same main tank as the playbook.** A start marks the playbook's main tank as the raid's main tank
  (`MEMBER_FLAG_MAINTANK`). Without the mark, mod-playerbots takes the first tank in raid order
  (`PlayerbotAI::GetMainTankGuid`), and its off tank taunted him from the bait spot.
- **Per-run state.** A start clears the last run's per-bot state (drag spot, stay points). The drag
  ends after 8 s at most, for a spot it cannot reach.

Checked live, ten bots:
- **Pull from the gate:** taunt at 23.5 yd; he stood 1.0–1.3 yd from his spot.
- **Pull right after a storm run:** the taunt waited 500 ms for the tank, at 25 yd; he ended 2.4 yd
  off.
- **Storm (NH):** everyone 0.0 yd off their spots in the countdown, the off tank on the bait spot.
  Charge 1 went to him (38.9 yd), then the tanks alternated.
- **Storm (HC):** the hunter on the bait spot, charge 1 to him, Disengage at 9.1 yd.
- **Spikes:** normal positions, all 0.0 yd off.
- **The raid's roster** shows Durgur as main tank.

Still open: in one fresh pull he slid 6 yd towards the gate while the main tank crossed his hitbox to
his tank spot (7.6 yd off, below the 10 yd drag threshold). He then stood still.

**The camera behind the entrance, and doors drawn shut (owner: "Yes, do it"; fixed).** At 30 yards
by Marrowgar's entrance the picture went dark. The camera collision already pulled in (it sat at
23 yards), but the dark plane was the entrance door itself: game object 201857, `ICECROWN_DOOR_04`,
a door the server reports open (GAMEOBJECT_BYTES_1 state 0). Our client drew every game object in
its Stand pose, so the open door was drawn shut. Now:
- **Door poses:** a game object holds its state's pose (Opened 149, Closed 147, Destroyed 151) and
  plays the motion once on a change (Open 148, Close 146, Destroy 150, Rebuild 152). This follows
  benilla-wotlk go_anim.rs. The missing-sequence remap is read in 3.3.5 at 0x70d224 (jump table
  0x70d4f8, "has sequence" 0x825ee0), including the frozen frame-0 legs.
- **Camera against game objects:** the camera also meets drawn game objects' M2 collision meshes,
  but a door or button only while closed (its hull does not swing with it).
- **Camera against terrain:** it now meets the terrain too.
- **Return:** after a pull-in it goes back out over 2 s on the cosine smoothstep (the camera arm,
  0x606f90 / 0x603d30). The constants are read from Wow.exe: 2.0 at 0xa4040c, 1/9 at 0xa1e354,
  0.1111121 at 0xa1ea80.

Checked live:
- the same shot shows the room with the character in front, and the camera sits at the full
  30 yards;
- from inside, the doorway stands open onto the corridor.

Tests: tests/camera-arm.test.ts (the arm, the remap). Not built: GAMEOBJECT_ANIMPROGRESS, the
Spawn / Despawn / Custom one-shots, and the AnimationData fallback chain for ids the remap keeps.

**Side effect today:** each change to a browser source file makes Vite reload the page, which goes
back to character select. That happened several times while I worked.

**The owner's reference raid (owner, 20 Nov: "nutze bitte das um immer die richtige Strategie zu
nutzen", then "versuch mal das so gut es geht nachzustellen").**

The source: <https://www.youtube.com/watch?v=VV0O787IMDk>, "[WOTLK] 17.12.2021 Rising Gods - ICC 25
- Eule", a balance druid's view. It has no description and no captions, so it was read frame by
frame at 1080p in the browser (Marrowgar runs 0:00–2:40, Bone Storm cast at 1:00):
- the boss is held in the middle of the rune circle;
- the whole raid, casters and healers included, stands as one tight stack in his back inside his
  red ring (the minimap shows the stack on the entrance side);
- through the storm the stack stays where it is and does not spread, while he whirls at the edges
  among a few players far out;
- spikes are killed inside the stack.

The owner added that the damage dealers stand in his back, not on a fixed point of the map (a boss
the tank puts down wrongly must still have them behind him), and that the tanks' spot is what must
be fixed.

The bots now play it. mod-playerbots' Marrowgar strategy is changed by
`server/patches/mod-playerbots-training.patch`, which `server/build.sh` applies:
- **Tank spot:** fixed, 14 yards south of the circle's middle (-415, 2211). That is inside his
  20.25-yard reach, so he stays in the middle, facing away from the entrance.
- **Everyone else but the hunters:** stands in his back (`IccLmStackSpot`: his position plus his
  combat reach less 4 yards, against his facing; no spot over a ledge). Coldflame widens the leash
  so they can step out.
- **During the storm:** the stack stays where it stood. The storm targets stand at the left end, as
  before.
- **Spikes:** melee in front of him go to the stack.

Measured live after a pull:
- boss at (-395, 2211) facing south;
- both tanks 20 yards in front of him (0°);
- six bots 16–24 yards straight behind him (165–180°), the hunter at 38;
- in the storm the tanks held (-415, 2211), the stack stayed, and he went for the farthest
  players.

The tips are rewritten after the video (tank: hold him in the middle, facing away from the stack;
damage and healers: stack in his back, casters included, and stay stacked through the storm). The
video is the first source under the tip.

Not compared side by side in one picture with the video. The trainee has to place himself; only the
bots follow the stack.

**The training follows the guides (owner, 20 Nov: "die Strategie und Spielweise sollte sich immer
an richtigen Guides orientieren").**

Read:
- [Warcraft Wiki](https://warcraft.wiki.gg/wiki/Lord_Marrowgar) (patch 3.3);
- [Warcraft Tavern (10)](https://www.warcrafttavern.com/wotlk/guides/Lord-Marrowgar-10/);
- [Noob to Boss](https://noobtoboss.com/lord-marrowgar-guide/);
- Icy Veins refused the request (403).

The guides agree on these points:
- two tanks stacked in front of him, sharing Saber Lash;
- about 10 s after the pull and after each storm to pick him up (the boss script's
  EVENT_ENABLE_BONE_SLICE);
- the raid on the back edge of the red ring;
- sidestep Coldflame;
- spikes dead within 3 s ("Boned" fails at 8 s);
- during Bone Storm, tanks and hunters at opposite ends so he bounces between them.

They disagree on where the rest waits during the storm (the wiki: spread out; Tavern: the middle;
Noob to Boss: the edges). The tips follow Tavern, because that is what the bots do.

The bots already play this. mod-playerbots' ICC strategy (`Ai/Raid/ICC/Action/ICCActions_LM.cpp`,
on by itself on map 631):
- the tanks hold y 2259;
- two ranged (hunters first) hold y 2179 during the storm;
- the rest stays in the middle.

Measured live in a storm run: the tanks were at 2255–2260, Ocnan and Stalorent at 2173–2179, the
rest at 2215–2230, and the boss went 2259 → 2189 → 2242 → 2179. A screenshot from the entrance
showed the tanks' end on the right, as the tank tip says.

The panel's tips are rewritten from this, with the sources in a comment and as links under the
tip. The spells' names in them are the client's own in the selected locale (deDE: Knochensturm,
Knochenstachelfriedhof, Eisflamme, Knochenschlitzen). A counter was added: freed within 8 s
("Boned"). In the run, the impaled player was freed after 2.7 s.

**Bots running on the spot, or jumping about (client, fixed).** Bots move only by SMSG_MONSTER_MOVE,
in paths of about one second each. Two things went wrong in the client:
- **Stale flags.** A bot's relayed heartbeat (the server's `SendMovementFlagUpdate` while it follows
  a path) carries its flags 0x8000001: SPLINE_ENABLED and forward. The relay handler dropped the
  running path. Once the path was over, the forward flag made the renderer play the run animation
  on the spot, and `currentPosition` pushed the bot on along its facing. Now:
  - a relayed packet with SPLINE_ENABLED leaves the running path as it is (Wow.exe 0x6ed990: the
    spline is stopped, 0x98b730, only when the movement info lacks 0x8000000);
  - a forward under SPLINE_ENABLED is the path's, not a walk of the bot's own
    (`ownMovement`). AzerothCore sets and clears the two together (MoveSplineInit::Launch,
    Unit::DisableSpline), and the client takes SPLINE_ENABLED off at the path's end (0x98c670).
- **Teleports ignored.** MSG_MOVE_TELEPORT, which the server sends for every summoned bot and pet,
  was not handled: the bots stayed where they had been until their next path. It is a relay like
  the others (0x740d30 case 0xc5 → 0x7189a0 → 0x6f1120: the movement info, then the new position).

Checked live: right after `.mgt go` the nine bots stand at the player (before, they stayed at the
old place until they moved). After a fight two bots had the stale 0x8000001 with no path, and they
stood. Tests: tests/object-movement.test.ts. Not compared with the native client side by side, as
the owner decided (no native test sessions).

The raid tab itself (Blizzard_RaidUI) works: ten members in their groups, class colours, levels,
leader crown, no Lua errors. When someone dies there, the colours change only with the next
roster update, as in the original: Blizzard's RaidGroupFrame_OnEvent reads `local arg1 = "...";`
(a string, not the event argument), so its UNIT_HEALTH branch never matches. Not checked: the
raid pullouts (dragging a group out of the tab).

**Also fixed tonight:** CanChangePlayerDifficulty / ChangePlayerDifficulty (0x52d000 / 0x52e420, the
raid's difficulty switch in the portrait menu, which raised a Lua error in a raid): the switch is
offered to the leader of a raid on a map with dynamic difficulty (Map.dbc flag 0x100: ICC). The
server side does nothing (AzerothCore ignores CMSG_CHANGEPLAYER_DIFFICULTY); heroic on AzerothCore is
chosen before entering (Schlachtzugsschwierigkeit, outside the instance).

Two more found while playing: a player's tooltip named the wrong side ("Horde" under an Alliance
dwarf; ChrRaces' side 0 is the Alliance, as UnitFactionGroup already had it), and the agent's
`click` aimed at a frame's middle instead of the middle of its hit rect (a party frame takes clicks
on its portrait only; the right-click menu on a raid member works).

**Switching roles (fixed).** Build raid used to run `addclass` for all nine places whatever was
already there, so a second Build raid with another role overfilled the raid. Now:
- the bots there keep a place of their class;
- the others leave the raid and log out;
- only the open places get new bots.

Checked live: a damage raid, then Build raid for tank. Durgur (paladin, the second tank) left,
Yegos (druid) came, ten in the raid.

**Tank role, played (checked live).** Webtest stood beside the bot tank Zalnatol at the tanks'
place. The combat log showed Saber Lash shared on the two of them: Zalnatol took 2–4k, Webtest
25–30k (no tank gear). The panel counted shared and alone correctly; the "alone" lashes were
real, when Webtest had the boss and nobody stood near. The boss attacks from 15–17 yards: his
combat reach is 20.25 (creature_model_info 31119), which is why the guides speak of standing in
his ring.

**The trainee impaled (checked live).** After ten spike starts it hit Webtest. Webtest hung on top
of the spike (UnitInVehicle 1), and the client showed the bots' skull mark above the spike and the
heals coming in.

**Not done / not verified:**
- **Healer role:** the test characters are warriors.
- **Heroic difficulty itself:** the rule is there; the instance was normal.
- **The raid pullouts.**
- **Bots' whispers** are partly English (mod-playerbots' texts have no German rows).


**No loot in training (owner, 20 Nov 2026; done).** Every training kill had brought the boss's loot
rolls on screen. The training AI now sets the boss's loot mode to 0 in its Reset. With that,
Unit::Kill fills no items, generates no money and does not set UNIT_DYNFLAG_LOOTABLE.

Checked live: the boss killed in a run (`.die`) lay dead with dynamic flags 0 (not lootable), no
loot event came, no roll window showed, and he came back 15 s later with the training AI.

## 20 Nov: Lord Marrowgar (boss training, first boss)

Webtest (GM, god mode) tanks, Webzwei (raised to level 80 with `.character level`, the ICC entry
needs it) is the Bone Spike target. All four abilities arrive and were recorded on both clients:
Saber Lash 69055, Coldflame 69140 -> 69138 -> NPC 36672 casting 69146 (it moves by MSG_MOVE_TELEPORT
every ~450 ms), Bone Storm 69076/69075 with 72701-72705, Bone Spike Graveyard 69057 -> 69062 ->
vehicle 36619 + Impaled 69065 + ride 46598. Coldflame trails and the Bone Storm draw. AzerothCore's
Marrowgar script sends no SMSG_UPDATE_INSTANCE_ENCOUNTER_UNIT, so there is no boss1 frame (the
native client would show none either). Fixed, each checked live:

- **Aura icons missing on first draw.** A spell record still on its way left the buff/debuff button
  empty (red frame only); the unit's UNIT_AURA now fires again once the record came.
- **UnitIsDead / UnitIsDeadOrGhost / UnitIsGhost** traced (0x60f480, 0x60f680, 0x60f580; the object
  tests CGUnit_C 0x716490, CGPlayer_C 0x6dac10): a ghost is dead-or-ghost, feign death counts for
  those outside the group, out-of-sight members by their party stats status.
- **Clicking units** (CGWorldFrame::FindClosestModel 0x4f9550 -> 0x81daf0): the ray against the
  skinned, visible triangles instead of a sphere from the M2 header box, which for BoneGuard.m2 is
  25949 yards and made Marrowgar unclickable.
- **Model scale** (0x71c110): CreatureModelData's own scale times the display's; Tauren women
  (1.25) were drawn 20% too small. Marrowgar's 4.5 is right; the FOV (54 deg vertical, 0x606b30 /
  0x607cb0 / 0x6bf370) and the interface size match the native client (compared at 1272x720 with
  the owner's screenshot).

Not built yet: passengers on vehicle seats (an impaled player is not lifted onto the spike; the
seat lookup is 0x756ec0, its placement still to trace), IsCurrentSpell for the auto attack, the
world in front of a clicked unit (0x4f9930 asks CWorld::Intersect first). 264 tests (262 pass,
2 live ones skipped).

## Evening (19 Nov): the latest stretch, in short

Each item is below in full (search its bold title); all are uncommitted, each tested and checked live
unless its entry says otherwise. 261 tests (259 pass, 2 live ones skipped); the deDE/enGB text check
passes; the ledger has 369 functions traced (309 before this stretch).

- Bind-on-equip confirmation; the pet's bar and commands (a tamed wolf live); the unit stat functions
  traced (two old guesses were wrong); pet cooldowns and cleared cooldowns.
- Movement states with their acks (water walk, slow fall, hover, may fly); GetInstanceInfo;
  SetUIVisibility (Alt-Z).
- The minimap's group dots and edge arrows, and the member stats the client asks for.
- Account data (with a browser cache, because AzerothCore does not hand the character's back),
  macros (lists, editing, running, /stopmacro, the action bars, the icon picker, #showtooltip icons
  and cooldowns), key bindings and the account's and character's CVars kept across sessions.
- Edit boxes: the caret where the cursor is, line breaks in multi-line boxes, OnCursorChanged (the
  macro editor works without Lua errors).
- Things for you: Webtest has a tamed wolf stored on the server that it cannot call (a warrior); Webtest
  and Webzwei are ghosts; Webtest has the macro "Hallo" on its stance bar (slot 84).

## Morning (19 Nov): creatures in the ground, combat

The owner saw creatures sink into the ground and did not see combat working.

- **Creatures in the ground:** a creature's path (SMSG_MONSTER_MOVE) was followed as one straight
  line from start to destination. The points between, which follow the ground (4–6 per path in
  Northshire), were thrown away, so a wolf walking over a hill went through it. The points are now
  read: packed offsets in quarter yards from the middle of the path, WoWee decodePackedDelta, or
  Catmull-Rom points for smooth paths. The unit follows them at an even speed and faces the way it
  goes. Measured live over 30 s of walking creatures: the old line sank up to 3.2 yd below the
  ground, the real path at most 0.5 yd. The rest is the server's navigation mesh against the drawn
  terrain. So, as the client does (benilla-wotlk ground_clamp_creatures), a creature is now drawn
  on the floor below it, within 4 yd down and a step up. The server's height is kept for flying
  paths, units the server keeps up (levitating, swimming, flying, hovering flags from the create
  block) and units under a water surface. Tests: tests/object-movement.test.ts.
- **Combat** works against the server: swings both ways, damage, the kill, XP and loot, the combat
  log and the threat glow, all checked live. Two things made it look broken:
  - An attack from too far away showed nothing. SMSG_ATTACKSWING_NOTINRANGE / _BADFACING now show
    the client's ERR_BADATTACKPOS / ERR_BADATTACKFACING on the next frame. The message repeats every
    4 s while the attack runs, until a swing lands; _DEADTARGET, _CANT_ATTACK and
    SMSG_CANCEL_COMBAT end the attack silently (benilla-wotlk swing_refusal.rs). Seen live:
    "Ihr seid zu weit entfernt!".
  - The weapon stayed on the back while swinging. A unit that auto attacks
    (SMSG_ATTACKSTART..STOP) is now drawn with its weapons in hand, and the player sends
    CMSG_SET_SHEATHED 1 as the client does (benilla-wotlk reconcile_sheath). Seen live: the sword
    in hand during the fight.

  Tests: tests/melee.test.ts.
- **Not done:**
  - A creature that comes into view while walking stands until its next move. The create block's
    spline is read past, not followed.
  - AnimationData.dbc weapon flags (stowing for some animations) and mounted riders are not part of
    the sheath rule yet.
- **Observed, not ours:** a wolf attacked just as it began a wandering walk finished the walk on the
  server (12 yd away). It then stayed in combat for 30 s without moving or swinging. Its position
  matched the server's, and the fight went on when the character walked over. This looks like
  AzerothCore's creature AI; checking it needs server-side GM commands.
- **The action bar keys (1–=) did nothing.** There were two causes:
  - The client's secure buttons read `frame:GetAttribute(prefix, name, suffix)`, the modified
    attribute lookup in SecureButton_GetModifiedAttribute. Ours read only the first argument, so
    every SecureActionButton_OnClick found no "type" and did nothing. GetAttribute now tries
    prefix..name..suffix, "*"..name..suffix, prefix..name.."*", "*"..name.."*", then name
    (benilla-wotlk attributes.rs, the engine's 0x49f2d0). Attribute names now match regardless of
    case, as the engine's store does.
  - Attack (6603) was sent as CMSG_CAST_SPELL, which the server ignores. The client's cast
    attempt turns the auto attack on or off instead (benilla-wotlk ui_action SPELL_ATTACK), so
    UseAction, CastSpell and /cast now do the same as AttackTarget.

  Checked live: wolf targeted, key 1 pressed through the real input path, CMSG_ATTACKSWING, the
  sword drawn, 9 swings, the wolf dead, XP. Tests: tests/lua.test.ts, tests/melee.test.ts,
  tests/world-spells-stats-channels.test.ts.
- **Tab (TargetNearest\*)**, read from Wow.exe (0x524fc0 the cycle, 0x524440 the candidates,
  0x5131d0 the order, 0x518e40 the modes) and measured in the native client beforehand. The
  measurement used an add-on in the native client while the browser recorded every unit's live
  position; for it the native client and the realm list pointed at this server for a while,
  restored since:
  - **Candidates:** within 30° of the facing up to 41 yards (3D), any other way up to 10 yards. No
    critters, pets or gas clouds (CreatureType.dbc flag 1). The unit's model must be drawn: a unit
    behind the camera is not picked even straight ahead of the character. That check (unit+0xb8,
    0x77f0b0) is missing from the old project's notes, which say "the camera is not consulted"; the
    measurement and the binary agree on it.
  - **Order and cycle:** the 30° ones first, then by distance. The list is kept while presses come
    under 3 s apart and taken anew at a wrap once it is a second old.
  - **Code:** src/world/TabTarget.ts, all seven TargetNearest\* functions, plus GetPlayerFacing.
  - **Checked live:** Tab picks the thug ahead and stays on it when it is the only one in reach.
    With the camera turned away (character unchanged) it picks nothing; with the camera back, the
    thug again. Tests: tests/tab-target.test.ts.
  - **Not done:** a vehicle as the mover, party and raid modes (no group yet).
- **Audit against Wow.exe** of the engine values built so far (Ghidra decompilation plus capstone):
  - **Confirmed as built:**
    - Threat: the colour table 0xad2d70, the status + 1, the 1/1.1 and 1/1.3 scaling (0x7374c0).
    - Nameplates: 41 yards, 3D (0x72b331), creature types 8 and 12, the model check.
    - The swing refusal: 0x6d5ef4, the 4 s repeat. The error table's key column starts at
      0xac8af0, so 0xe7 is ERR_BADATTACKPOS and 0xe6 ERR_BADATTACKFACING.
    - The animation's sheath reconcile (0x738180).
    - UPDATE_MOUSEOVER_UNIT (0x142): fired only for a new unit, never on leaving (0x51f790).
    - The name height in the world: 0.2 yd, 0.375 × height above 4 yd (0x7e5640, 0x7e5420).
    - Frame Raise (0x4951a0); frames start at level 0, strata 3 (0x4922f0); SetParent gives
      exactly parent level + 1 (0x4911b0); GetPlayerFacing (0x60a490).
  - **Fixed:**
    - "Boss" is the creature's type flag 4 (0x715d70), not rank 3. It decides the tooltip's BOSS,
      the level "??" / UnitLevel −1 and the plate skull. The rank reads 0 for pets (0x718a00);
      UnitClassification answers "normal" without a unit and "trivial" for rank 5 (0x60d970). A
      hostile player 10 levels up also reads "??".
    - The player's attack draws the weapon at once: CMSG_SET_SHEATHED right after
      CMSG_ATTACKSWING (0x6e2610), also from ranged; before, it waited for SMSG_ATTACKSTART.
    - Creatures keep the server's height also while falling (MOVEMENTFLAG_FALLING, 0x6eaba0).
    - SetFrameLevel raises by at most 128 at a time (0x4910a0) and refuses a negative level with
      the client's error (0x49e9d0). That exposed a real loader bug: the XML `parent` attribute was
      not inherited from templates, so ChatFrame1 (FloatingChatFrameTemplate → UIParent) and the
      options frames (OptionsFrameTemplate → GlueParent) had no parent at all. Fixed in UiLoader.
    - GetPlayerFacing answers 0 without a player.
  - **Open:** whether names over heads keep a minimum size on the screen (the 3D text in
    0x482110), the hover height, the sky bands, the water colour, the portrait light and the
    doodad visibility (all stand-ins, marked in their files).
  - **Checked live:** no Lua errors in GlueXML or FrameXML; ChatFrame1 under UIParent; the attack
    packets CMSG_ATTACKSWING, CMSG_SET_SHEATHED, then SMSG_ATTACKSTART; UnitClassification; the
    text check. 175 of 177 tests pass, 2 skipped.
- **Target and camera keys**, read from Wow.exe:
  - **Targets:**
    - TargetLastTarget (0x525d70): the target before; without one it clears and remembers.
    - TargetLastEnemy / TargetLastFriend (G): 0x525df0 / 0x525e50.
    - AssistUnit (F, 0x525eb0): the unit's target; the assistAttack CVar also attacks; the client's
      error lines.
    - FocusUnit / ClearFocus (0x522480, 0x51ff20): client side, PLAYER_FOCUS_CHANGED, the
      FocusFrame.
    - InteractUnit (0x527f00).
  - **Selection bookkeeping** (0x524bf0): every target change keeps the last target, the last
    enemy and the last friend. During the auto attack a new hostile target is attacked unless
    stopAutoAttackOnTargetChange is set.
  - **Unit tokens** (0x60abf0): focus, none, and "target" chains (targettarget, focustarget). The
    unit events go to "focus" as well as "target".
  - **Camera views** (End/Home, SetView, SaveView, ResetView, FlipCameraYaw; 0x6039b0 …): the
    client's five default views (0xad1ba8).
  - **Checked live:** focus and FocusFrame, TargetLastTarget, G after clearing, F during a fight
    (selects the player), End twice to view 4 (13.88 yd, 30°), Prev, Flip, Save and Reset. Tests:
    unit-tokens, camera-views.
  - **Not built:** the view blend over time, saved views across sessions, FollowUnit (the client's
    follow movement), party, raid, pet and vehicle tokens.
- **Creatures that come into view mid-walk** now walk on: the spline of their create or movement
  block (MovementPacketBuilder::WriteCreate: flags, final facing, time passed, duration, nodes,
  mode, destination) is read and followed, started that long ago. Before, they stood until their
  next SMSG_MONSTER_MOVE (a Northshire peasant up to 14 s). Live: 42 of 84 creatures came into
  view mid-walk on one walk through Northshire. Their path put them 0.6–1.8 yd from the block's
  position on arrival, which is the server's position lagging the path (AzerothCore updates it
  every few hundred ms). Test: object-movement.
- **Keys still without their engine function:** FollowUnit, TakeScreenshot.
- **Reverse engineering only (owner's decision, 19 Nov 2026):** engine behaviour now comes from
  Wow.exe alone, no test sessions in the native client.
  - **The ledger:** docs/RE-LEDGER.md lists all 2976 Lua functions and widget methods the client
    registers (104 name/function tables read from the binary) against this client: traced 28,
    built 1299, stub 213, missing 1414, unchecked 22 (Path and ControlPoint animations, which
    cannot be created here yet).
  - **"Built" is not "1:1":** most were written from FrameXML's use of them and the reference
    projects. "Traced" means the decompiled function was followed and its address cited. The
    way to 1:1 is to turn built into traced, function by function, from the decompilation.
  - **Audit, first rounds** (the ledger's queue, by call sites in the interface; traced 28 → 51):
    - **Colours and alphas are bytes** (0x960420, 0x48bd20): clamped, `trunc(v × 255 + 0.5)`.
      GetVertexColor and GetTextColor read byte × 0.00392156 (float), so white is 0.9999978.
      SetVertexColor without an alpha keeps it. A texture's or font string's SetAlpha is its vertex
      colour's alpha; a frame's alpha byte reads back / 255.
    - **GetText answers nil for no text** (FontString 0x48d730, Button 0x977a10); ours answered "".
    - **The client's usage errors:** SetTexture answers 1 (not true); SetTexCoord takes exactly 4
      or 8 values within ±10000; SetScript only a function or nil; RegisterEvent / UnregisterEvent.
    - **IsModifiedClick / GetModifiedClick / SetModifiedClick** (0x55f940): Bindings.xml's modified
      clicks against the held modifiers (others may be held too; a lone button against the last
      press). It was a placeholder.
    - **Tooltips:** AddLine, AddDoubleLine and SetText colour gold without a colour (0xad2d2c).
      SetOwner hides the tooltip first, checks its owner, and reads an unknown anchor as
      ANCHOR_LEFT.
    - **UnitName:** two nils for no unit, UNKNOWNOBJECT for a name not known yet, its usage error.
    - **Open:** AddDoubleLine's wrap (the binary passes argument 10, an earlier measurement saw no
      wrap; decide in 0x61fec0), SetScript's error for a script type an object lacks, SetTexture's
      nil for a missing file, other players' realm in UnitName.
  - **Audit, next round** (traced 51 → 75):
    - **Edit boxes** (SetText 0x975e80 / 0x966580, the text setter 0x965960, Insert 0x975e10):
      the same text again changes nothing. A numeric box takes nothing that is not all digits.
      SetMaxBytes(n) and `bytes="n"` keep n − 1 bytes, cut on whole characters. Insert puts the text
      in at the cursor and keeps only what fits the limits. SetText runs OnTextSet at once.
      **OnTextChanged is not run inside SetText:** it follows in the box's next frame update, after
      its OnUpdate (0x967670 → 0x967020 → 0x965460), so only while the box is shown. Its userInput
      is true for typing and Insert, false for SetText. Ours ran it at once; checked live with
      the chat box ("/y " still switches it to "Schreien:").
    - **Font strings without a font** refuse SetText and SetFormattedText with
      "Font not set" (0x48d780, 0x48d800), as the client does. No such error on the login screen,
      character select or the world's main windows.
    - **PlaySound, PlaySoundFile, PlayMusic** (0x9858b0, 0x9859b0, 0x985950): their usage errors
      and answers (1 for the file ones); nothing is heard yet.
    - Matched without change, now cited: Button SetText / SetFormattedText, SimpleHTML SetText,
      SetTextColor of all font types (colour reader 0x960420), Show / Hide (the protected-frame
      refusal 0x488540 needs tainted code, and none runs here).
    - **Seen while checking:** the friends window (O) errors on `ShowFriends`, which was never
      built (the social list).
  - **Audit, third round** (traced 75 → 86):
    - **IsMouseOver always answered false** (a placeholder). The character, spellbook and other
      micro buttons open their window in OnMouseUp only `if self:IsMouseOver()`, so a click on them
      did nothing. Now the pointer is tested against the region's rectangle, each edge moved by
      its offset (top, bottom, left, right), strictly inside (0x49e100, 0x488570). Checked live:
      the character button opens and closes the window.
    - **RegisterForClicks did nothing** (every button answered every release). Now the names
      (0x96e9c0, any case: `LeftButtonDown` … `Button31Up`, `AnyDown`, `AnyUp`) replace the set; a
      new button answers LeftButtonUp only (constructor 0x970520). A press with "Down" registered
      clicks with down = true (0x96fa90), the release of the pressed button under the pointer with
      down = false (0x96fb60). Checked live: right-click on the player frame opens its menu, and
      the stance bar's buttons answer left and right releases (AnyUp).
    - **AddMessage** (0x972f20, 0x96a9f0): `("text", [r, g, b,] typeID, backFill, accessID,
      extraData)`. Without all of r, g and b the frame's font colour is used and the rest move up
      three places. Ours took white and fixed places. backFill adds the message as the oldest. The
      MessageFrame's (0x9747c0) is white without a colour and has no usage error.
    - **CreateFrame** (0x81bb20): the id argument (it was ignored), and the client's errors (type,
      parent, each template of a list, unknown type).
    - **SetPoint** (0x49db10): a name must name a region, and a leading `$parent` is the nearest
      named ancestor (0x48b540). Unknown points are errors, and the offsets count only as a pair.
      A region can't anchor to itself or to a region whose anchors lead back to it (0x4891d0).
      The GlueXML options use `"$parentToggle"`.
    - **SetFontObject** (0x48d380, 0x4a3790): a Font, a font name or nil; a font string is not a
      font; no font loops.
    - Matched, now cited: LockHighlight / UnlockHighlight, SetBackdropBorderColor, SetFocus.
      GetNumRaidMembers (0x572b40) reads the group count that SMSG_GROUP_LIST fills, so it stays 0
      until groups are built.
- **Instances (19 Nov):** the test account (id 2) has GM level 3 (acore_auth.account_access, on
  the owner's word). With `.gm on` and `.tele <name>` (acore_world.game_tele) the client gets into
  instances:
  - **The Deadmines** (map 36, one building and no terrain) and **Naxxramas** (map 533) load after a
    far teleport, and logging in inside an instance works. Naxxramas's creatures stand within
    0.08 yd of the server's height; Patchwerk shows with his boss frame and tooltip.
  - **Floors in buildings were the frame's cost:** each unit's floor lookup tested a downward ray
    against every triangle of the building groups it overlapped, 1.5 ms a unit in Naxxramas
    (44 ms frames with 25 units). It now walks each group's collision tree (MOBN / MOBR, the
    client's BSP): 0.09 ms, frames 11.8 ms (median). The walls and camera test use it too. Checked
    against the full search on all 14 Naxxramas buildings (35,700 rays, no difference).
  - **Names over heads from the binary** (PlayerName.cpp, 0x7e5640, 0x7e5420): text in the 3D world,
    a line 0.2 yd tall for a unit up to 4 yd high and h × 0.375 × 0.2 yd above, so it shrinks with
    distance. Ours kept a fixed screen size scaled by the unit's height, which made a boss's name
    giant.
  - GetBattlefieldInfo (0x54d770) answers nothing with no battlemaster list open; every
    ZONE_CHANGED_NEW_AREA called it. The gateway now serves models under `Particles\` (the
    teleport's LoginFX.m2).
  - **Not right yet (instances):** the buildings' indoor light. Naxxramas is bright and flat purple; the native
    client draws it dark. The interior ambient colour (MOHD) and the map's own Light.dbc entries
    are not applied (WmoRenderer.ts says so). The character select scene was never built (black).
- **Groups (19 Nov):** a second test account (WEBTEST2, character Webzwei; tools/create-test-account.ts
  and create-test-character.ts with `--slot 2`, the password only in `.env`) logs in on a second page
  (`?autologin=2`, driven with `node tools/agent.ts --page 2 …`). Both characters are level 10 (GM
  `.levelup`), which the server requires to form a raid.
  - **From the binary:** the handlers of SMSG_GROUP_LIST (0x6d8870), _INVITE, _CANCEL, _DECLINE,
    _SET_LEADER, _DESTROYED, _UNINVITE, SMSG_PARTY_COMMAND_RESULT and SMSG_PARTY_MEMBER_STATS[_FULL]
    (src/world/Group.ts), and 34 Lua functions (src/world/GroupApi.ts): GetNumPartyMembers,
    GetRaidRosterInfo (its 14 answers), UnitInRaid (0-based, as in 0x60ca20), GetPartyLeaderIndex
    (1 after leaving a group, as the client keeps it), InviteUnit, AcceptGroup, LeaveParty,
    ConvertToRaid, PromoteToLeader, GetLootMethod, UnitClassBase, and more. party1-4 and raid1-40
    resolve as unit tokens. A member out of sight is drawn from the stats packets and the name query
    (which now keeps race, gender and class).
  - **The client's message table** (0xac8af0, 730 rows) is generated from the binary
    (tools/re/messages.py → src/generated/game-messages.ts): key, how it is shown, chat type. The
    group's lines use it ("Webtest lädt Euch in eine Gruppe ein.", "Eure Gruppe wurde aufgelöst.").
  - **Checked live with both pages:** invite and accept (the popup on page 2), the party frame
    (Webzwei with portrait and health), names, leader, loot method; converting to a raid (refused
    with ERR_RAID_DISALLOWED_BY_LEVEL until both were level 10), the raid window with group 1 and
    "Gruppe 1" on the player frame; leaving.
  - **New tools:** tools/re/handlers.py (every opcode's handler in Wow.exe), tools/re/events.py
    (event numbers to names, the table at 0xc24eb0), tools/re/messages.py.
  - **Also from the binary, for the frames that came up:** IsBattlefieldArena, GetVoiceStatus,
    GetMuteStatus, UnitHasLFGDeserter, UnitHasLFGRandomCooldown, SetLFGComment.
  - **Then (traced 117 → 131):**
    - **Raid target icons** (MSG_RAID_TARGET_UPDATE 0x5743b0, SetRaidTarget 0x574ab0,
      GetRaidTargetIndex 0x572ab0): alone the client marks a unit itself, in a group it asks the
      server; a new party or raid asks for the full list. Over the head a 1 yd square of
      UI-RaidTargetingIcons stands on the name (PlayerName.cpp 0x7e5640). TARGET_ICON_SET goes to
      CHAT_MSG_TARGETICONS (chat type 0x34, from the client's type -> event table at 0x9fbe80),
      which the default chat window does not show (flag 0 in 0x9fb964, as in the client).
    - **Ready check** (MSG_RAID_READY_CHECK 0x574d50, _CONFIRM 0x5744f0, _FINISHED 0x572560, the
      timer 0x573390): 30 s; the leader or a raid's officers see ready / not ready / waiting;
      RAID_MEMBER_NOT_READY, RAID_MEMBERS_AFK, READY_CHECK_ALL_READY or READY_CHECK_FINISHED.
      Checked live: the window on page 2 ("Bereitschaftscheck von Webtest."), both answers.
    - **Unit tokens by name** (0x60a630): a token that is no token is the player's or a raid or party
      member's name ("Webzwei", "Webzwei-target"). ReadyCheck.lua compares the initiator by name;
      without it the initiator was told they were AFK.
    - **Raid management** (0x573b50, 0x573c90, 0x573ef0, 0x573fd0, 0x52dc20, 0x52de60, 0x52e1b0,
      0x52df40, 0x52cf60): SetRaidSubgroup, SwapRaidSubgroup, PromoteToAssistant, DemoteAssistant,
      SetLootMethod (with the master looter), SetLootThreshold, Set/Clear/GetPartyAssignment
      (main tank, main assist), with the client's refusals. Checked live: Webzwei moved to group 3,
      made assistant, master looter and main tank; the server's messages arrive.
    - tools/re/handlers.py also reads registrations that push a register (589 handlers now).
  - **Not built yet:** LFG and battleground groups, party pets (partypet1-4), the ready check's
    sound and the raid icons' fading.
- **A boss fight (19 Nov): Patchwerk in Naxxramas** (GM `.cheat god on`, `.gm off`, attacked live):
  - **What the fight sent that the client dropped:** the player's speeds (SMSG_FORCE_*_SPEED_CHANGE),
    the power updates (SMSG_POWER_UPDATE), emotes. Now built from the binary:
    - **Speeds** (0x732450 → 0x7307a0): packed GUID, counter, (a u8 for the run speed), f32; the
      mover takes it and answers with the _ACK (counter, MovementInfo, speed, as AzerothCore reads
      it). Checked live with `.modify speed 2`: both changes acknowledged, run 14 yd/s.
    - **Power** (0x7236c0, 0x722c50): held under the maximum; UNIT_<POWER> only when it reaches the
      maximum (the bars read it as they update). Rage rose live in the fight.
    - **Emotes** (0x6cfe70, 0x73ab90): Emotes.dbc field 2 plays once, not while dead or moving.
      The packet arrives for waves and critical hits; the animation itself is not checked by eye.
    - **GetUnitSpeed** (0x613290), missing before: the speed of the movement now.
  - **Boss frames** (SMSG_UPDATE_INSTANCE_ENCOUNTER_UNIT 0x5eddd0, the list 0x5ed7b0 / 0x5ed870 /
    0x5ed750): boss1-4 by priority, INSTANCE_ENCOUNTER_ENGAGE_UNIT. Patchwerk sends none (AzerothCore's
    Naxxramas does not use them; the ICC and Ulduar bosses do), so not seen live yet; unit tested.
  - **Frame time in the fight:** units 17.5 ms with 84 in view, effects 9.4 ms for 3330 particles.
    - A unit's ground is now kept while it stands still; asked again when terrain, a building or
      a doodad's collision arrives (a geometry counter).
    - Particles fill one growing Float32Array without making arrays per particle; checked against
      the old code on the same particles (21,600 values, largest difference 5e-7). 4286 particles
      now take 3.4 ms. A frame in the fight: 15.4 ms median.
  - Logging in inside a raid instance one is not saved to puts the character at its entrance
    (Dragonblight, map 571): the server's doing, and Northrend draws.
- **Boss frames live: the Blood Prince Council in ICC** (`.tele BossPrinceCouncil`, map 631; its
  three princes send SMSG_UPDATE_INSTANCE_ENCOUNTER_UNIT, unlike Patchwerk):
  - Engaged: Boss1-3TargetFrame show Prinz Valanar, Keleseth and Taldaram, with health; the raid boss
    emotes ("Prinz Valanar beginnt, 'Machtvollen Schockvortex' zu wirken!") come up in the middle.
    GM mode made them reset: the three disengage packets close the frames. Frames 11 ms (median).
  - **Knockbacks** (SMSG_MOVE_KNOCK_BACK, 0x7307a0 case 0xef -> 0x72d1b0): cos, sin, horizontal and
    vertical speed; the character falls along the arc and answers CMSG_MOVE_KNOCK_BACK_ACK. Live:
    three Shock Vortex knockbacks, each answered, the session stayed up.
  - **Roots** (SMSG_FORCE_MOVE_[UN]ROOT, 0x6eed70): the ROOT flag (turning only) and the ACK.
  - **Other units' movement states** (SMSG_SPLINE_MOVE_*, 0x741c30 -> 0x740ba0): root, gravity, walk,
    swim, flying, water walk, slow fall, hover, with AzerothCore's flag for each (the client's
    setters run through its movement state machine); hover and flying lift them off the ground.
  - **SMSG_NOTIFICATION** (0x401280): a system line ("DEBUGACTION: " left out; the "~" forms not built).
  - Not built yet then: the stand state, SMSG_SPELLLOGEXECUTE, combo points, the aggro sound
    (SMSG_AI_REACTION), sounds. The first two followed:
- **Animations, the spell-effect log, the indoor light (19 Nov):**
  - **The client's animation chain** (Wow.exe 0x724500, the rules it asks in order) read out. Built
    from it: the **stand state** (0x71e1f0: sitting down 96 then 97, sleeping 99/100, kneeling
    114/115, the chairs 102-104, standing up 98/101/116), after movement, spell kits and combat,
    and then an **NPC's emote state** (0x7171c0: UNIT_NPC_EMOTESTATE through Emotes.dbc).
  - **Animations in .anim files:** a sequence without flag 0x20 keeps its keys in
    `<model><id>-<variation>.anim` (offsets from the M2's track arrays into that file); they were
    not read, so those bones kept the bind pose. Now read when first needed (sitting is one).
  - **DoEmote** (0x500980, 0x6dd9e0): an emote that sets a stand state (Emotes.dbc type 1; the
    states the mask 0x10b allows) sends CMSG_STANDSTATECHANGE, as the client does; AzerothCore
    does not do it for the text emote. Checked live: /sit sits down cross-legged, walking stands up.
  - **SMSG_SPELLLOGEXECUTE** (0x6d3220, its jump table at 0x6d3660 / 0x6d368c): SPELL_DRAIN,
    SPELL_LEECH, SPELL_EXTRA_ATTACKS, SPELL_INTERRUPT, SPELL_DURABILITY_DAMAGE, SPELL_SUMMON,
    SPELL_RESURRECT in the combat log; an effect the client does not read ends the packet.
  - **Building interiors** (Naxxramas was bright and flat): the client fixes a group's MOCV colours
    at load (FixColorVertexAlpha, 0x7d7380: the transitional batches' vertices halved, the others
    min(255, (c * a / 64 + c) / 2)), and its MapObjDiffuse vertex shader passes them through
    (arbvp1 in the client's Shaders folder) for the effect to double (MapObj.wfx: Mod2x). Ours
    doubled the raw colours. Checked live: the entrance hall is dark as in the native client.
  - Not right yet: units inside buildings are still lit by the outdoor light; the transitional
    batches' own lighting; swimming and other animation rules of the chain (0x717050 and on).
  - **A background tab stalls:** the browser throttles a tab that is not in front; logging in only
    went through with the tab in front. A code change reloads both pages.
- **The glue screens' backgrounds (19 Nov):** the login screen and character select were black.
  The Model frames now draw in 3D (src/world3d/ModelScene.ts, src/ui/modelFrames.ts):
  - **The Model frame from Wow.exe:** SetModel 0x960530, SetCamera 0x960970 -> 0x95f9f0 (the
    model's camera by index, kept for a model still loading), SetSequence 0x9607e0 (an animation
    id 0..506, error past it), the fog (SetFogColor 0x9611a0 turns it on, ClearFog 0x961470 off,
    SetFogNear/Far only the distances), SetLight 0x960d20 / 0x960a10 (colours times intensity,
    white without one). The ModelFFX light sets (ResetLights 0x4e6be0, AddLight / AddCharacterLight
    / AddPetLight 0x4e6c60 / 0x4e6d60 / 0x4e6e60: methods on top of Model's, 0x4e6bc0) and the
    XML's fogNear, fogFar, glow, FogColor.
  - **The draw (0x95fc30):** the frame's rectangle as viewport; the camera's position and target
    are their bases plus their tracks (93 keys on the login camera); the vertical field of view is
    fov / sqrt(1 + aspect^2) (0x4becf0 -> 0x6bfe00, sqrt at 0x88db80). The model animates with
    its particles, texture animations and colours. M2 batches flagged unfogged (0x2) now skip the
    fog in the unit shader too (the Stormwind sky was flat pink).
  - **Character select:** SetCharSelectModelFrame 0x4e2f60, SetCharSelectBackground 0x4e44e0 ->
    0x4e3c10; the selected character (SelectCharacter 0x4e4580) stands on the background's
    attachment 0 (0x4e3cd0 -> 0x831630, through the attachment lookup), turned by
    SetCharacterSelectFacing (degrees, 0x4e3030 -> 0x4e2e70), lit by GlueParent.lua's RaceLights
    (merged: ambients summed, up to four directional lights; the unit shader takes four more).
  - **The draw order of blended batches** (the login scene had no ground: its snowfield, plane 10,
    was drawn before the sky, plane 0, and none of them writes depth, so the sky covered it). The
    client sorts them (Wow.exe 0x821a20 fills a record per batch, 0x81ef30 compares): priority
    plane (skin batch +1) ascending, then the distance of the submesh's sort centre (+0x20, moved
    with its bone +0x12; flags 0x1/0x2 take the sphere's near or far side, radius +0x2c) far
    first, then material layer. Now so for every animated model (units, held items, spell
    effects, the glue scenes); the doodads (M2Renderer) still draw in the skin's order.
  - Checked live: the Icecrown scene on the login screen (clouds, snow, animated), Webtest in
    Stormwind at sunset, turning him, entering the world and logging out again; the Orc, Night
    Elf, Death Knight and Undead scenes switched in by Lua (all test characters are human).
    Frames on the login screen 1.7 ms (median). Tests: tests/model-frames.test.ts; 205 tests
    (203 pass, 2 skipped); the text check passes; the ledger has 149 traced.
  - **Not done:** the models' own point lights and directional lights (the backgrounds use
    RaceLights, the login scene its ambient light); the ModelFFX glow (a bloom); ribbons; a Model
    frame without a camera; the weapons' sheath at character select comes from the inventory type
    (the character list has no item template), not checked against the client. Model frames in
    the world interface (character sheet, dressing room) do not draw yet.
- **Character creation (19 Nov)** (src/glue/CharacterCreation.ts, the functions in GlueApi.ts),
  from Wow.exe's CharacterCreation.cpp (the 32 glue functions of the table at 0xac4228):
  - **Races** (0x4e1c20): the playable ones (ChrRaces flag 0x1 clear), Alliance first, then
    Horde, by FactionTemplate's group mask and FactionGroup.dbc; enabled when the account's
    expansion (SMSG_AUTH_RESPONSE byte 10, now read) reaches the race's. Classes from
    CharBaseInfo.dbc, the roles of GetSelectedClass from the bytes at 0xa394af (0x552940).
  - **The look** through CharSections (0x4f3ba0 and its counts), with the client's rule for which
    sections may be taken (0x4f3a40 -> 0x4f39a0: flag 0x1 and not 0x4/0x8; a death knight's need
    0x4 or 0x10): skin, face, hair style, hair colour and facial hair each step to the next one that
    fits (0x4eb150, 0x4eb710, 0x4f0490, 0x4eb500, 0x4ebca0); each race and sex keeps its look while
    another is shown; Reset and Randomize pick random allowed ones; the class changes to a random
    valid one when a race cannot have it.
  - **The scene:** the character in its class's starting clothes (CharStartOutfit.dbc, its race,
    class and sex packed into one field: Dbc reads such tables as words now) on the background's
    attachment 0, turned by SetCharacterCreateFacing; gnomes in the dwarves' scene, trolls in the
    orcs', death knights in Acherus (GetCreateBackgroundModel 0x4e0dd0).
  - **CreateCharacter** (0x4e0380 -> 0x4d8c60): CHAR_CREATE_IN_PROGRESS, CMSG_CHAR_CREATE (name,
    race, class, sex, skin, face, hair style, hair colour, facial hair, outfit), then the answer's
    client string; on success the character screen with the new character selected.
  - **Checkbuttons:** SetChecked(0) left buttons checked (GlueXML unchecks the race buttons that
    way), so a second race could not be picked. The client reads such flags with one helper
    (0x815500, 183 callers): nil false, a number unless it truncates to 0, strings by their first
    letter or on/off/enabled/disabled, no argument the default. Built as `clientBoolean`; only
    SetChecked uses it so far.
  - Checked live: human rogue, female orc death knight in Acherus, cycling all five looks, a
    human warrior created as **Webdrei** (now on the test account, level 1; deleting characters
    is not built), "name not available" for the same name again, "enter a name" for none, Back;
    enGB shows no German text on the screen. Tests: tests/character-creation.test.ts (against
    the client's tables), 209 tests (207 pass, 2 skipped); the ledger has 176 traced.
  - **Not done:** the client's own name check before sending (0x7e1e90, the reserved and profane
    lists; the realm checks); GetRandomName (its button stays hidden in GlueXML); paid services
    (CustomizeExistingCharacter, PaidChange_*); the other 182 callers of the flag helper are not
    moved to it yet.
- **Bodies that vanished, white cloaks, deleting characters, doodads' blend order (19 Nov):**
  - **A male orc death knight showed only his helm, shoulders and a white cone.** Some hair and
    facial hair styles name scalp or facial hair textures the client does not ship (e.g.
    Character\Orc\FacialUpperHair03_00.blp; 196 of the 30,973 allowed looks of the offered races
    and classes, orcs, draenei, blood elves, tauren, undead), and one missing layer failed the whole
    composed body. A missing layer is now left out; only a missing skin fails the body.
  - **Cloaks were white** (in the world too): the cape is the body model's texture of type 2,
    `Item\ObjectComponents\Cape\` + ItemDisplayInfo field 3 + `.blp` (Wow.exe 0x4f21e0); it was
    never set. Now for players, NPCs and corpses.
  - **Deleting a character** (DeleteCharacter 0x4e33a0 -> 0x4d8cc0): CHAR_DELETE_IN_PROGRESS,
    CMSG_CHAR_DELETE with the GUID, then the list again (or the answer's string). Checked live
    through the client's own dialog (typing LÖSCHEN): Webdrei is gone, Webtest stays selected.
  - **Doodads' blended batches** now draw after all opaque ones, sorted as the client sorts
    (BatchOrder.ts, 0x81ef30): the farther placement first, then priority plane, the batch's
    sort point far first, material layer. Goldshire: frames 9.2 ms (median), as before.
  - Tests: 211 (209 pass, 2 skipped).
  - **One list for the world's blended M2 batches** (the client sorts all of a scene's M2s in one,
    0x821a20 walking the scene's models): doodads, units, held items and spell effect models now
    queue their blended batches (BatchOrder.ts BlendedQueue: each entry binds its own program,
    buffers, bones and place), and WorldView draws the queue once all opaque geometry is down, before
    the particles. Live in Goldshire: 7 blended batches a frame, 11 with an aura's effect model;
    frames 6.6 ms (median), the queue 0.25 ms. The glue scenes keep sorting per model (their
    background and character have different lights). Particles and ribbons are still drawn apart.
- **Widget methods the loaded interface called and we lacked (19 Nov),** from Wow.exe:
  - **Chat history** (CSimpleEditBox): AddHistoryLine 0x976110, SetHistoryLines 0x976770,
    ClearHistory 0x9761a0; a ring of slots; Up or Ctrl+P the previous line, Down or Ctrl+N the next
    (0x967760 -> 0x966670 / 0x966600). The XML's `ignoreArrows` is the alt-arrow-key flag (0x96746a,
    bit 0x10 at +0x2a0, as SetAltArrowKeyMode): the chat box has it, so an arrow without Alt goes
    on to the key bindings. Checked live: Up walks the character with the chat open; Alt+Up brings
    back the last lines.
  - **SetChecked-style flags** are not the only ones: the same reader (0x815500) now also serves
    SetMinimumWidth's force, SetUserPlaced and SetResizable.
  - **ColorSelect** (all 12 methods, 0x970830..0x9710d0): HSV kept, RGB through bytes (0x984f60 /
    0x985030), the thumbs placed (0x96e0b0 / 0x96e170), OnColorSelect(r, g, b). The wheel and
    the value bar are images the client makes (0x96e6c0: 128 x 128, hue atan2 + pi, saturation
    distance / 64; 0x96e2a0: white with a black-to-white gradient); now drawn. Checked live:
    the colour picker shows its wheel and bar, the thumb on the chosen colour. Picking with the
    mouse is not built.
  - **Moving, sizing, dragging:** StartMoving / StartSizing / StopMovingOrSizing, SetUserPlaced,
    SetResizable, Set/GetMin/MaxResize, RegisterForDrag (0x4a0480..0x4a0e20); the frame put on a
    TOPLEFT anchor on the screen (0x48a5f0), following the cursor (0x48abd0: edges by the dragged
    point, within the bounds); drags start after 1 % of the screen (0x48f950, 0xac1264) and end in
    OnDragStop and OnReceiveDrag instead of OnMouseUp (0x48fce0). Checked live with a test frame
    dragged across the screen.
  - ScrollingMessageFrame GetMessageInfo / RemoveMessagesByAccessID (0x973150 / 0x973270),
    GameTooltip SetAnchorType / GetMinimumWidth (0x61d3d0 / 0x61d0d0), FontString GetFieldSize
    (8191, 0x48bc70), Frame AllowAttributeChanges (0x49f210).
  - The ledger: 205 traced (from 176), 1336 missing. Of the call sites in the loaded interface,
    about 90 % reach a built function. Tests: 215 (213 pass, 2 skipped); the text check passes.
- **Raid and unit states (19 Nov, the owner away):**
  - **The ledger counted dead placeholders:** 30 `fn("X", nil)` lines in WorldApi.ts stood before
    the real functions (SpellApi, StatsApi, QuestApi, ItemApi) and were overridden, yet the ledger
    called those functions stubs. Removed; the ledger now calls a name a stub only when no
    registration of it has a body. One placeholder (UnitIsTappedByAllThreatList) stood after a new
    real one and would have switched it off: removed too.
  - **Unit states from their fields** (UnitIsAFK 0x60cc30, UnitIsDND, UnitIsCharmed, UnitIsPossessed,
    UnitOnTaxi, UnitIsTapped / ByPlayer / ByAllThreatList, UnitIsCorpse, UnitIsPVPFreeForAll /
    Sanctuary, UnitIsTrivial 0x6de130 with its level table at 0xa31bb8, UnitCreatureFamily with
    CreatureFamily.dbc). Live: /afk sets and clears UnitIsAFK; a level 4 Defias is trivial at
    level 10.
  - **Raid locks:** RequestRaidInfo (CMSG_REQUEST_RAID_INFO), SMSG_RAID_INSTANCE_INFO (0x501030) ->
    UPDATE_INSTANCE_INFO, GetNumSavedInstances / GetSavedInstanceInfo (0x4ff2c0, ten values: name,
    id, reset, difficulty, locked, extended, id high word, isRaid, players from MapDifficulty.dbc,
    the difficulty's name); SMSG_RAID_INSTANCE_MESSAGE (0x50ca80): the reset warnings and
    "expired" as system lines, the welcome as RAID_INSTANCE_WELCOME with the name and difficulty
    (DUNGEON_NAME_WITH_DIFFICULTY). Live in Naxxramas: "Willkommen in der Instanz "Naxxramas
    (10 Spieler)". Instanzzuordnungen laufen in 1 Tag 12 Stunden aus." After Patchwerk's kill,
    GetSavedInstanceInfo(1) live: "Naxxramas", 3, 127570 s, 1, locked, not extended, isRaid, 10,
    "10 Spieler". I removed that lock again (`.instance unbind all`) to get a fresh Patchwerk; the
    test character now has a lock for a later Naxxramas instance, and it is level 12 from the kills.
  - **The action bar's state:** IsCurrentAction (0x5aa240 -> 0x806030: the spell being cast or
    channelled, the auto attack while the player has an attack target) and IsAutoRepeatAction
    (0x5a9470); ACTIONBAR_UPDATE_STATE and CURRENT_SPELL_CAST_CHANGED (the pair 0x53b480 fires)
    after the player's cast events and attack start and stop. Live: the Auto Attack button on the
    warrior's stance bar (slot 73) checks while attacking and unchecks after. Next-swing spells:
    the client keeps a cast object for each asked-for cast (0xaf5254, read by 0x805f30) until it
    goes off or fails; now Casting.pending (cleared by SMSG_SPELL_GO, SMSG_SPELL_FAILURE,
    SMSG_CAST_FAILED). Live: Heroic Strike stayed checked from the click until the swing (the server
    failed it there for lack of rage, 40 packets later). Not built: the auto-repeat spell's tracking
    (no hunter or wand yet), auras that make a spell current (stances' and presences' own check in
    0x802cb0).
  - **Action bar pages and extra bars:** ChangeActionBarPage (0x5a7f60, 1..6 with the client's
    error, ACTIONBAR_PAGE_CHANGED), GetActionBarPage, GetActionBarToggles (PLAYER_FIELD_BYTES'
    third byte), SetActionBarToggles (CMSG_SET_ACTIONBAR_TOGGLES). Live: two extra bars switched on
    went to the server and came back through the field; switched off again after.
  - **The mouse pointer** is the client's own now: Interface\Cursor\Point.blp (the gauntlet) on
    every screen, and SetCursor (0x5104a0: its 52 names and their files from the table at
    0xad2808, or a texture) / ResetCursor; shown as the page's CSS cursor (src/browser/Cursors.ts).
  - **The world's pointer over units** (Wow.exe 0x4f7a50, src/world/WorldCursor.ts): friendly NPCs
    by their NPC flags in the client's order (repair, innkeeper, taxi, trainer, spirit healer,
    banker, …, vendor's bag, gossip's speech bubble), "unable" beyond combat reach + 4 yards;
    lootable corpses (bag, LootAll with auto loot), skinnable ones, attackable units (sword,
    grey beyond reach). Live: the grey sword over a far Defias, the sword at 2.9 yards. Not built:
    quest givers' cursors (0x715ea0), a creature's own cursor, player corpses' race skins,
    vehicles, and the exact weapon reach (taken as 5 yards + both combat reaches).
  - **Group loot rolls** (src/world/LootRolls.ts, the handlers behind 0x6d84f0): SMSG_LOOT_START_ROLL
    (0x6fb2c0) gives each roll the client's next roll id and fires START_LOOT_ROLL, at most four at
    a time; GetLootRollItemInfo with the reasons need, greed and disenchant are disabled
    (0x6fa7a0); RollOnLoot / ConfirmLootRoll (0x6fbc70) ask CONFIRM_LOOT_ROLL for a bind-on-pickup
    item and CONFIRM_DISENCHANT_ROLL first, then send CMSG_LOOT_ROLL; SMSG_LOOT_ROLL, _ROLL_WON and
    _ALL_PASSED write the client's chat lines; the master looter's list and GiveMasterLoot.
    **Checked live** on Patchwerk (10) in a raid of two:
    - Two GroupLootFrames with the epics; disenchant greyed (the server's mask 0x07 has no
      disenchant bit).
    - Need on the belt and Greed on the cape, each after the bind-on-pickup question.
    - The chat: "Ihr habt für [Verdorbener Gurt der Heilung] 'Bedarf' ausgewählt", "Wurf für Bedarf:
      84 für [...] von Webtest", "Ihr gewinnt: [...]". Both items are now in the bags.
    - A roll left for 60 s ends as the server's pass: "Ihr habt gepasst bei" and "Alle haben
      gepasst bei".
    A test plays the recorded packets. Not seen live: another player's roll (Webzwei could not
    enter the instance: AzerothCore summons only GMs into it), master loot, disenchant.
  - **Why the first roll never came, and two faults it showed:**
    - **Packets overtook object updates.** Compressed SMSG_UPDATE_OBJECT inflated asynchronously
      while every later packet was handled at once. A respawned Patchwerk's first patrol move
      arrived before his create and was dropped, so the client drew him at his spawn point while
      the server walked him 80 yards away. The corpse was out of loot range on the server.
      - Fix: the session now waits for an object update before reading the next packet
        (WorldSession.inOrder), as the native client applies it in its handler.
      - Live: Patchwerk's patrol now matches the server's `.gps` within 0.3 yards at three points.
    - **A stop is where the server says** (Wow.exe 0x73c8e0, the stop case). Within the CVar
      `pathDistTol` (1 yard, registered at 0x715340) the unit is put at the stop's point. Farther,
      it goes there in a straight line at 4 x its run speed, at least 28 yd/s. Our handler kept
      the client's own position instead. Run speeds are read from the create block and
      SMSG_SPLINE_SET_RUN_SPEED. Tested with Patchwerk's real stop packet.
    - **A far teleport kept the old map's objects.** The native client deletes its object manager
      there (0x403d10 -> 0x403b70 -> 0x4d6750), and the server sends the new map's objects again.
      Ours kept a dead Patchwerk from the old instance, which Tab could target and the server did
      not know. Now every object but the player goes at SMSG_NEW_WORLD.
      - Live: after Naxxramas -> Dragonblight -> Naxxramas, no object is more than 1000 yards away
        and there is only the new Patchwerk.
    - A corpse beyond reach: the native client asks for its loot all the same (0x6dac40; it would
      first walk there with click-to-move, which is off by default and not built), so the server's
      release is what it gets too. What it does not do is ask while the player moves (movement
      flags & 0xc010ff); now ours doesn't either. Not built: the player's loot animation there.
  - **Instances** (src/world/Instances.ts):
    - Difficulty: GetDungeonDifficulty / GetRaidDifficulty (0x515790 / 0x515810: the group's in a
      party or raid, else the own). SetDungeonDifficulty / SetRaidDifficulty (0x526050 / 0x5261a0:
      leader only, else ERR_NOT_LEADER). The server's MSG_SET_*_DIFFICULTY and
      SMSG_INSTANCE_DIFFICULTY. The client's lines ERR_DUNGEON / RAID_DIFFICULTY_CHANGED_S
      (0x524720 / 0x524780); inside a raid instance the line names the instance's own difficulty.
    - Resets: ResetInstances, SMSG_INSTANCE_RESET / _FAILED.
    - The lock warning: SMSG_INSTANCE_LOCK_WARNING_QUERY -> INSTANCE_LOCK_START / STOP (0x513b20).
      GetInstanceLockTimeRemaining (0x516340, with the bosses killed from DungeonEncounter.dbc),
      RespondInstanceLock, and SMSG_INSTANCE_SAVE_CREATED's INSTANCE_SAVED (0x52bb10).
    - SetSavedInstanceExtend (0x50dc10).
    - **Checked live:**
      - SetRaidDifficulty(2) in Dragonblight: "Schlachtzugsschwierigkeit auf '25 Spieler'
        gesetzt.", the server agreed. Inside Naxxramas it refused, and both lines named
        "10 Spieler".
      - The server's 50 s cooldown sent it back once (its own English line). It is on 10 players
        again.
      - Extending the Naxxramas lock: "Eure Instanzzuordnung für Naxxramas (10 Spieler) wurde
        verlängert." The server's lock list shows it extended. Undone the same way.
      - ResetInstances goes out; the server had nothing to reset (a raid lock is not reset by it).
    - **Not seen live:** the lock warning (it needs entering an instance the group is saved to
      differently), and reset lines. Not built: Icecrown's heroic switch on dynamic-difficulty maps
      (0x52d8d0, CMSG_CHANGEPLAYER_DIFFICULTY).
  - **Range:** UnitInRange (0x612f10: a party or raid member in sight within 40 yards, 0xa0ff3c) and
    CheckInteractDistance (0x51b240: squared distances 900 / 123.46 / 100 / 900 at 0xac8a64..70).
    Live with Webzwei:
    - Next to each other: all 1.
    - About 17 yards apart: in range, inspect and follow yes; trade and duel nil.
    - 48 yards apart: all nil.
  - **Loot opt-out:** SetOptOutOfLoot / GetOptOutOfLoot (0x52cf00 / 0x52c2d0) with
    CMSG_OPT_OUT_OF_LOOT. Live: "Ihr passt nun auf Beute." and "Ihr plündert nun Beute mit."
  - **Spell range** (src/world/SpellRange.ts): IsSpellInRange (0x541c60) and IsActionInRange (0x5a9d50)
    through the client's own test (0x809610). First, whether the spell can take the unit at all,
    else nil: its Targets mask with its implicit targets; enemy, ally, party, raid or any unit;
    dead targets; creature types. Then the min and max (0x7ff480): SpellRange.dbc's hostile or
    friendly pair, melee range as both combat reaches + 4/3 (at least 5), both reaches added to a
    unit's max, 8/3 more when both move, next-swing spells 100 yards. Measured in 3D (0x803850). The
    gateway's spell records now carry the fields it reads.
    - **Checked live** with the warrior's spells on the Defias near Goldshire:
      - Throw (5-30 with the ranged flag, + 3 for the two reaches): 1 at 6 and 32 yards, 0 at 35.
      - Heroic Strike: 1 at 35 (next swing).
      - Auto Attack: nil, its Targets mask is empty (0x809610 gives nil for it too).
    - **Not built:** pets as targets, game objects and corpses, the thrown or ranged weapon's own
      range (RangedModRange), talents' range mods, the AttributesEx5 0x800 test. Not seen live:
      friendly spells (the warrior has none yet), the moving leeway.
  - **Looting while moving:** refused, as 0x6dac40 does (see the loot rolls above). Live: a
    right-click on a corpse while turning sent nothing; standing still it looted.
  - **Item counts on the action bar** (src/world/ActionCounts.ts):
    - GetActionCount (0x5a7d10, filled by 0x5aa5c0): an item's carried number, or the casts a
      spell's reagents allow (0x7ffa30). ACTIONBAR_SLOT_CHANGED(slot) fires for each slot whose number
      changes.
    - IsConsumableAction, IsStackableAction, IsEquippedAction (0x5a9360 / 0x5a8470 / 0x5a88b0).
    - GetItemCount (0x51c2e0) by id, link or name, with charges; it was missing. The gateway's spell
      records now carry the reagents.
    - PlaceAction (0x5ab120), for an item on the cursor.
    - **Checked live:** five Minor Healing Potions (`.additem 118 5`); GetItemCount by id, link and
      name. One potion was gone before the packet log of this session started; the server's bag
      agrees there were 4.
      - Placed on the Battle Stance bar's third button, which showed "4".
      - A click used one (CMSG_USE_ITEM), and the button showed "3" through ACTIONBAR_SLOT_CHANGED(75).
    - **Not built:**
      - PlaceAction's other cases: the slot's old action onto the cursor; spells, macros,
        equipment sets and companions on the cursor; the bar lock.
      - PickupAction; GetActionText (macros and equipment sets do not exist here yet).
  - **Spells and actions on the cursor:**
    - PickupSpell (0x541200 -> 0x53baf0); PickupAction (0x5abe70); PlaceAction's swap (0x5ab120).
      What the cursor holds goes into the slot, and the slot's old spell or item onto the cursor.
    - UseAction with something on the cursor places it (0x5abbc0), so a click on a button puts it
      down. SpellApi's second, dead UseAction is gone.
    - GetCursorInfo for a spell ("spell", book index, "spell") and an action item (0x515200);
      CursorHasSpell.
    - ACTIONBAR_SHOWGRID / HIDEGRID while one is held; the held spell's icon is the pointer.
    - **Checked live:**
      - PickupSpell("Werfen") showed the empty-slot grid; a click on the fourth stance button
        placed it (CMSG_SET_ACTION_BUTTON slot 76, spell 2764).
      - PickupAction(76) then PlaceAction(75) swapped it with the potions, and PlaceAction(76) put
        the potions down: Throw on the third button, the potions ("3") on the fourth.
    - **Not built:** dragging (the agent has no drag; the spellbook's OnDragStart calls the same
      PickupSpell), the pet book, macros, equipment sets, companions, the bar lock, the pickup sounds.
  - **GetComboPoints** (0x611670): from SMSG_UPDATE_COMBO_POINTS (0x519780, UNIT_COMBO_POINTS), for a
    rogue or druid on the unit they are on. Live only as 0 for the warrior; no rogue to test with.
    **OffhandHasWeapon** (0x5eac10): the off hand holds a weapon (item class 2); live nil (nothing
    there).
  - **The durability figure's alerts** (src/world/InventoryAlerts.ts). GetInventoryAlertStatus
    (0x5e7fa0) reads a table that 0x5e90d0 refreshes on item changes, with UPDATE_INVENTORY_ALERTS
    and UPDATE_INVENTORY_DURABILITY:
    - 0x5e8fe0, per slot (0xa1ce4c: armour, weapons, ammo): ITEM_FIELD_FLAGS 0x10 or durability 0
      gives 2; durability 5 or less gives 1; fewer than 21 ammo gives 1.
    - Live: all 0 at 15/25 durability; using a potion fired UPDATE_INVENTORY_DURABILITY.
    - The low and broken states are unit tested only. `.die` in GM mode changed nothing, and I
      left the character's gear alone.
  - **Aimed spells (targeting mode, 0x80cce0).** A spell or an item's use that needs a ground spot or
    an item waits for one. Targets flags 0x40 / 0x10 / 0x4000 (0xd3f4e4 / 0xd3f4e0).
    - Lua: SpellIsTargeting, SpellCanTargetItem, SpellStopTargeting (Escape through FrameXML,
      right click in the world), SpellTargetItem, SpellTargetUnit.
    - A click on a worn or bag item gives it the item (0x5e85d0 -> 0x5210d0). A left click in the
      world gives it the ground spot under the pointer (a ray against terrain, buildings and doodads,
      WorldView.groundPoint).
    - The cast pointer shows meanwhile. The aimed item use goes out as CMSG_USE_ITEM with its
      targets.
  - **GetWeaponEnchantInfo** (0x5eaca0): the temporary enchantments on both hands. The time left
    comes from SMSG_ITEM_ENCHANT_TIME_UPDATE (0x6e6330 -> 0x7070e0), the charges from the item.
  - **Checked live:**
    - A Rough Sharpening Stone (`.additem 2862`) put the client in targeting mode. A click on the
      worn Großschwert sent the aimed CMSG_USE_ITEM; the server cast Sharpen Blade and sent 3600 s.
    - GetWeaponEnchantInfo: 1, 3596563 ms, 0 charges; the buff frame showed the sword with
      "60 Min.".
    - Blizzard (taught with `.learn 10`, removed after with `.unlearn 10`) waited for a spot. A click
      on the world went out as a ground cast six yards ahead; the server cast it there (it hit two
      Defias).
    - Throw does not enter targeting mode.
  - **Not built:**
    - the ground circle (radius at 0xd3f4d8);
    - the unable pointer over a spot out of range;
    - the pet's spells.
  - **A cast's own target (0x80c790):**
    - No target flags: it goes at once without a target.
    - Otherwise the target, if the spell can take it (0x80bc80; taken as the 0x809610 test,
      SpellRange.canTarget). Else, with autoSelfCast on and no friendly target, the player.
    - Else a spell for enemies fails in the client: SPELL_FAILED_BAD_TARGETS with a target,
      SPELL_FAILED_BAD_IMPLICIT_TARGETS without. Any other spell waits for a unit (targeting mode).
    - Live with Throw: no target gave "Kein Ziel" and sent nothing; oneself as target gave
      "Ungültiges Ziel"; a Defias went out with its GUID (the server refused: no thrown weapon).
    - Not built: the client's own range error before sending (0x809610 with errors on), the
      `local_5` case 16 of 0x80c790, and the weapon pick for enchant spells (effect 0x36) there.
  - **Range errors before sending** (0x80cce0 -> 0x809610 with errors): the unit a spell would take is
    measured first. Beyond the max it shows SPELL_FAILED_OUT_OF_RANGE (0x61), inside the min
    SPELL_FAILED_TOO_CLOSE (0x80), and nothing is sent. Live with Throw: 39 yards "Außer
    Reichweite", 3 yards "Ziel ist zu nah.", no CMSG_CAST_SPELL either time.
  - **The aiming circle is not built:** Wow.exe holds no string for a target circle, and the radius at
    0xd3f4d8 belongs to the preview of a placed game object (effects 50, 76, 81, 104-107).
  - **Small functions:**
    - RandomRoll (0x516610) and MSG_RANDOM_ROLL's line RANDOM_ROLL_RESULT (0x6e2e90).
    - The summon confirmation: SMSG_SUMMON_REQUEST (0x6d8680 -> 0x513bf0, CONFIRM_SUMMON),
      GetSummonConfirmSummoner, GetSummonConfirmAreaName, GetSummonConfirmTimeLeft,
      ConfirmSummon, CancelSummon.
    - GetItemSpell (0x517100); HasFullControl (0x611600, SMSG_CLIENT_CONTROL_UPDATE).
    - GetFramerate; IsMouseButtonDown (0x5148b0).
    - Live: `/zufällig 1 50` printed "Webtest würfelt. Ergebnis: 3 (1-50)". GetItemSpell(118) gave
      "Heiltrank"; GetFramerate about 33 in the hidden-then-shown pane; HasFullControl 1.
    - Not seen live: a summon (it needs a warlock or a meeting stone).
  - **Quest givers' pointers** (0x715ea0, ahead of the NPC flags in 0x4f7a50):
    - The quest status (SMSG_QUESTGIVER_STATUS) picks Quest, QuestRepeatable or QuestTurnIn, with the
      "Unable" form beyond reach.
    - Else the creature's own IconName: through the file table (0x616280), or as its own file
      Interface\Cursor\[Unable]<name>.blp (0x715f20).
    - Checked with Goldshire's live data: Marshal Dughan (status 8, 18 yards) gives UnableQuest; an
      NPC without a status gives UnableSpeak by its flags.
    - The drawn pointer itself was not checked: you were using the mouse in the page then.
  - The ledger: 280 traced, 133 stubs (from 197), 1303 missing. Tests: 238 (236 pass, 2 skipped).
- **Your Edge tab:** it had been open across several gateway restarts in the night ("Failed to
  fetch", 10,000 errors). Item records are asked for again each frame, but a model or building
  that failed once stays missing until the page is reloaded. Reload the page after a gateway
  restart. Two pages with the test login also take turns kicking each other off the account.

## Milestone 1: closed

The acceptance table is in [SPEC-M1.md §9](SPEC-M1.md). In short:

- **Logout**: the game menu's Logout with the client's 20 s countdown, Cancel, back to character
  select over the same connection, and in again. Exit Game with "Exit now". (`src/world/Logout.ts`)
- **Error paths**: wrong password, gateway down, authserver down, worldserver down at login and while
  in the world: each ends in the client's own dialog.
- **Language switch** (your choice: login screens + game menu): `enGB` / `deDE` buttons top right.
  On the glue screens at once; in the world through the client's Exit Game dialog, Cancel keeps the
  language. Everything is rebuilt without a page reload; the account name is kept.
- **Text check** `node tools/check-text.ts`: login, character select, world, character window,
  spellbook, bags, game menu. deDE has no enGB text and enGB no deDE text.
- **Performance**: login screen ~0.3 s (target 3 s), world interface 1.1 s (target 5 s), idle frames
  max 4.8 ms (target 50 ms).

Bugs found and fixed on the way:

- After a logout the old world client kept receiving packets and crashed into the disposed Lua
  state: every part of a world client now subscribes through `WorldSession.scope`, which `close()` ends.
- "Exit now" disposed the Lua state while its own click handler ran: leaving the world now waits for
  the call to return.
- Missing engine functions on these paths: `InCinematic`, `SetUIVisibility`, `SpellStopTargeting`,
  `ClearTarget`, `strlenutf8`, `RunScript`, `EditBox:GetUTF8CursorPosition`.

## Decisions I made for you (please check)

1. In the world the language switch uses the client's own Exit Game dialog (countdown, "Exit now",
   Cancel) rather than a plain logout, because the native client also has to be left to change its
   language.
2. Leaving the game (Exit Game, Exit now) in the browser shows the login screen: a page cannot close
   itself.
3. The tests that prove `ruRU`/`esES`/`esMX` are rejected keep those codes (acceptance point 4 lists
   them as the only matches).

## Still yours to decide

- SPEC-M1 §8.3: copy the deDE client's DBCs into AzerothCore's `dbc/deDE/` so server-built texts
  (some channel and zone names) are German. Not done: it changes the server's data volume.
- AzerothCore's message of the day is English ("Welcome to an AzerothCore server."): server config.
- NPC gossip texts come in English: AzerothCore's `npc_text_locale` has no German rows here (quest
  texts are German). Importing them is a server data change.
- GM rights for the test account, or a second account, for testing instances and groups.

## Milestone 2 (the 3D world): started

Plan and recommendations in [SPEC-M2.md](SPEC-M2.md) (yours to confirm). Done and checked live:

- The gateway serves the world's files (`World\`, `Tileset\`, `Textures\`, `Character\`, `Creature\`,
  …), still only the file types each root holds.
- **Terrain** (`src/world3d/Adt.ts`, `TerrainRenderer.ts`): WDT and ADT parsed in the browser, the
  3 × 3 tiles around the character drawn under the interface with their texture layers and alpha
  maps. Tested against Northshire's real tile: the ground under the character matches the server's
  height within a yard.
- **Camera** behind the character: 54° vertical field of view and ±89° pitch as traced from Wow.exe
  (benilla-wotlk), distance from the client's `cameraDistance`. Left drag turns the camera, right drag
  turns the character too, the wheel zooms.
- **Walking**: the client's own bindings (W/A/S/D, Q/E, arrows, Num Lock autorun, run/walk) call
  `MoveForwardStart` & co.; the character moves at the server's speeds over the ground and every
  change goes to the server as the native client sends it. **The server accepts it**: after a new
  login it places the character where it walked to.

- **Buildings** (`src/world3d/Wmo.ts`, `WmoRenderer.ts`): root and group files, materials and
  textures. The placement matrix (WoWee's, from 1469 measured placements) is tested against the
  bounding box MODF stores for every building on Northshire's tile: all within half a yard.
- **Trees and props** (`src/world3d/M2.ts`, `M2Renderer.ts`): static M2 models with skin profile 0
  and the client's blend modes (alpha key at 224/255 as traced). 4933 placements around Northshire,
  about 180 drawn per frame after frustum culling. Frames: median 25 ms, max 40 ms.
- The gateway now also accepts `&'(),+` in paths (`WEAPONS&ARMOR`).
- **Units** (`src/world/ObjectMovement.ts`, `src/data/ModelTables.ts`, `src/world3d/M2Animation.ts`,
  `UnitRenderer.ts`): the client keeps every unit, player and game object the server shows (86 around
  Northshire), follows other players' movement packets and creatures' paths (SMSG_MONSTER_MOVE), and
  draws creatures with their display's model and skin textures, skinned on the GPU and animated
  (stand, walk, run). A rabbit hops through the grass, the abbey's horse stands at the stable.
- Agent: `objects` (what is nearby), `camera --at <entry>` (look at it), `key W --hold 2000`,
  `enter-world`, `screenshot --frame <name>`.
- **Characters** (`src/data/CharacterModels.ts`): players (your own character too) and humanoid NPCs
  are drawn with their race's model and their look. NPCs wear their baked texture
  (`Textures\BakedNpcTextures\…`), players a texture composed in the browser from CharSections
  (skin, face, beard, scalp, underwear) and their worn items' region textures; hair texture; the
  geosets of hair style, beard and worn items (sleeves, boots, robes, belt, tabard, cloak) as the
  reference traced them. Your warrior stands in his recruit's vest, trousers, belt and boots.
- `tools/dump-dbc.ts`: prints DBC rows field by field, to check field positions against the data.

Not yet for characters: weapons, helms and shoulders (attached models), the helm's hair rules.

- **Jumping and falling**: Space jumps (gravity 19.291105, take-off 7.955547, terminal 60.148 as
  traced from Wow.exe), walking off an edge falls, the server gets MSG_MOVE_JUMP with its jump data,
  heartbeats in the air and MSG_MOVE_FALL_LAND. The jump animation plays. Checked live.
- **Buildings carry you** (important for raids, whose maps are buildings): the ground is the highest
  of terrain and building floors within a step above the feet (MOPY DETAIL faces excluded, as
  traced). Checked live: walking into Northshire Abbey the height follows its floor (81.9 over terrain
  at 80.3).
- **Walls block** (a body of 0.5 yards tested at knee and chest height, sliding along a free axis)
  and the **camera** comes in front of a wall between it and the character. Checked live inside the
  abbey. An approximation of the reference's capsule sweep; doodads and units do not block yet.
- WMO-only maps (raid instances): not tried yet.

## Milestone 3 (targeting and combat): started

- **Targeting** (`src/world/Units.ts`): a left click on a unit in the 3D world picks it by a ray
  against the drawn units and selects it as the native client does (CMSG_SET_SELECTION,
  PLAYER_TARGET_CHANGED). The interface's own TargetFrame shows it: name (creature names from the
  server's query, in the session's language), level, health, power, classification, and the name's
  colour from the reaction (FactionTemplate.dbc) and the selection colour palette traced in
  benilla-wotlk. Checked live: "Stellvertreter Willem", level 18, 417/417, friendly.
- The target's health, level, power, faction and model changes reach its frame (UNIT_HEALTH & co.).
- Agent: `click-unit <entry>` clicks a unit where it stands on the screen.
- **Melee** (`src/world/Melee.ts`, `CombatLog.ts`): `AttackTarget`/`StartAttack`/`StopAttack`
  (CMSG_ATTACKSWING/ATTACKSTOP), the server's attack start/stop (PLAYER_ENTER/LEAVE_COMBAT), and
  every swing (SMSG_ATTACKERSTATEUPDATE) as a combat log entry (SWING_DAMAGE / SWING_MISSED, in the
  order the client's Blizzard_CombatLog reads) and UNIT_COMBAT. The combat log keeps real entries
  now, with its cursor, retention time and the client's own filters. Combat state from the player's
  flags (PLAYER_REGEN_DISABLED/ENABLED, UnitAffectingCombat). Spells cast with a target selected
  name it (TARGET_FLAG_UNIT), so targeted abilities reach it. Dead units play their death animation.
- **Checked live: the first fight.** The warrior walked to a "Erkrankter junger Wolf", selected it
  by clicking, attacked: 11, 10, 11 damage (the last with 1 overkill), the wolf bit back for 1 each
  time, then it lay dead (health 0). The player frame showed the combat state, the attack button lit.

- **Auras** (`src/world/Auras.ts`): buffs and debuffs from SMSG_AURA_UPDATE(_ALL) for every unit;
  `UnitAura`/`UnitBuff`/`UnitDebuff` (name, icon, stacks, duration, expiry, caster; HELPFUL, HARMFUL,
  PLAYER filters), `CancelUnitBuff`, UNIT_AURA. Checked live: the warrior's Battle Stance shows in
  the client's own buff frame.
- **Spell combat log** (`src/world/SpellLog.ts`): spell damage, heals, periodic ticks, energize and
  misses, other units' casts (SPELL_CAST_START/SUCCESS), aura applied/removed/stacks, each with the
  spell's name in the session's language (an entry waits for a spell record that is not loaded yet).
  The target's casts drive its cast bar (UnitCastingInfo("target"), UNIT_SPELLCAST_* "target").
  Checked live: "Heldenhafter Stoß" on a wolf, a dodge, swings both ways.
- **Teleport verified**: the Hearthstone from inside the abbey brought the character home with the
  server's MSG_MOVE_TELEPORT_ACK answered (it was not checked before).

- **Mouseover and the unit tooltip** (`src/world/Mouseover.ts`, `UnitTooltip.ts`): the unit under
  the pointer in the 3D world is `mouseover` (UnitName("mouseover") & co., UPDATE_MOUSEOVER_UNIT). The
  engine's world tooltip: GameTooltip anchored by its own OnTooltipSetDefaultAnchor script, filled by
  `SetUnit("mouseover")` with the lines benilla-wotlk traced (name, subtitle, level line from the
  client's TOOLTIP_UNIT_LEVEL* strings with creature type from CreatureType.dbc, Elite/Boss/Spieler,
  faction from Faction.dbc, PvP, the skinning line on corpses) and the health bar; then
  OnTooltipSetUnit, where FrameXML recolours the name by reaction. It fades when the pointer leaves
  the unit, and is built again when the creature's name arrives. GameTooltip now also fires
  OnTooltipSetItem / OnTooltipCleared and answers GetUnit, IsUnit, GetSpell, IsEquippedItem.
  `UnitLevel` answers -1 ("??") for bosses and hostile units 10+ levels above, `UnitIsPVP` and
  `UnitCreatureType` are real. Checked live: "Erkrankter junger Wolf / Stufe 1 - Wildtier" (name
  yellow), "Stellvertreter Willem / Stufe 18 / Sturmwind" and "Wache von Nordhain / Stufe 65 /
  Sturmwind / PvP" (names green). Agent: `hover-unit <entry>`.
  Not measured natively: whether a player's tooltip names the faction (Allianz) and uses
  TOOLTIP_UNIT_LEVEL_RACE_CLASS ("Stufe 1 - Mensch, Krieger (Spieler)"); the faction rule (shown when
  the faction has a reputation entry). Not built: guild line, threat line, a tooltip refreshed while
  the camera turns under a still pointer.

- **Names above heads** (`src/world3d/UnitNames.ts`): the engine's name text over units, under the
  interface. The gate as benilla-wotlk traced it: the target always, the own name by `UnitNameOwn`,
  players by `UnitNameFriendlyPlayerName`/`UnitNameEnemyPlayerName`, critters by
  `UnitNameNonCombatCreatureName`, other creatures by `UnitNameNPC` (Wow.exe defaults: NPC and own
  names off), none for units that cannot be selected; a creature's subtitle as `<…>` below. Friz
  Quadrata in the selection colour, over the top of the model's mesh. Checked live with all options
  on (guards green, wolves yellow, the own name blue) and with the defaults (only the target).
  **Stand-in to measure**: the reference makes a line 0.2 yd tall in the world, which would be 30
  interface units at the default camera and 3 at 25 yd; I keep 12 units on the screen instead (scaled
  for big creatures by the reference's height law). Names are not hidden behind walls yet.

- **The client's light and sky** (`src/data/LightTables.ts`, `src/world3d/Sky.ts`): Light.dbc
  and its colour and float bands at the character's place and the server's time of day: direct and
  ambient light, fog colour and distances, the sky's colours (top to horizon). The axes of Light.dbc's
  positions were settled against the data: with WoWee's mapping Stormwind, Ironforge, Tirisfal and
  Duskwood fall inside their own lights, with no other mapping. The sun's direction from the client's
  DayNight table (benilla-wotlk), the summed light clamped to 1. Checked live in Northshire at the
  server's 02:40 (night: dark blue sky, blue moonlight) and at noon (set in the page: Elwynn's warm
  light, blue sky, fog at 125–500 yd); Duskwood's light (blue, fog ending at 180 yd) in the tests.
  Stand-ins: the heights of the sky's colour bands (the client draws a dome, and skybox models for
  some lights), how overlapping lights mix (not traced). Not yet: indoor (WMO) light, weather,
  underwater, the sun and moon discs, clouds.

- **Loot** (`src/world/Loot.ts`): a right click on a unit in the world interacts: a lootable corpse
  opens its loot (CMSG_LOOT), a living enemy is selected and attacked. The client's own LootFrame
  with GetNumLootItems, GetLootSlotInfo, LootSlot, CloseLoot & co., the coin row first (the client's
  coin icon ladder), taken rows stay gaps, the window lets the corpse go once it is empty. The chat
  lines the client writes: "Ihr erhaltet Beute: [item]." (LOOT_ITEM_SELF & co. from
  SMSG_ITEM_PUSH_RESULT), "Ihr plündert 1 Silber, 5 Kupfer" (YOU_LOOT_MONEY), loot errors as UI
  errors. Checked live: two young wolves killed, "Gesplitterte Klaue" and "Verdorbener Pelz" looted
  into the backpack, the chat line, the window closed. Neither dropped coins: the coin row is tested
  with AzerothCore's packet layout only. Agent: `click-unit <entry> --right`.

- **Talking to NPCs and quests** (`src/world/Quests.ts`, `QuestApi.ts`): a right click on a friendly
  NPC opens its gossip (CMSG_GOSSIP_HELLO) or its quests; the client's own GossipFrame, QuestFrame
  (greeting, details, progress, reward) and QuestLogFrame with the functions they call (about 90),
  the NPC's text with the client's placeholders filled ($N, $C, $R, $G…;, $B), the gossip option
  types from Wow.exe's table, the quest log from the player's fields grouped under zone (AreaTable)
  or sort (QuestSort.dbc), objectives ("Koboldgezücht getötet: 0/8") from the quest's template,
  QUEST_ACCEPTED / QUEST_WATCH_UPDATE so FrameXML watches quests, the objective tracker, the chat
  lines for accepting and completing. **Checked live, the whole first quest**: Stellvertreter
  Willem's gossip offered "Die Bedrohung von innen" (German quest text), Marschall McBride in the
  abbey took it ("Die Bedrohung von innen abgeschlossen.", 40 XP), offered "Säuberung im
  Koboldlager", which now stands in the quest log with its objective and in the tracker.
  Server data: NPC gossip texts come in English (AzerothCore's `npc_text` has no German rows here;
  quest texts are German). Not yet: quest-giver markers over heads, item rewards chosen (no quest
  with a choice tried), reputation lines, sharing, timed quests, POIs on the map.
- **Engine fixes found on the way**:
  - A ScrollFrame's child without anchors sits at its top left (scrolled), and what lies outside a
    scroll frame is clipped (GossipFrame and quest texts were invisible).
  - `SetParent` carries a frame's children to the new level and strata (QuestLog's detail scroll
    frame left its contents 200 levels below the panel).
  - Interface textures are clamped at their edges unless they tile (seams across parchments).
  - `FontString:SetAlphaGradient` (the quest text's fade-in, character by character).
  - The "fill the frame" default for regions without size or anchors applies to textures only; a
    font string is as wide as its text.
  - Walking: the step-up height is the client's 1.0 yards and the body's radius 1/3 (benilla-wotlk
    player/state.rs); walls are tested just above the step height. Doodads (M2) with a collision
    mesh (header 0xD8/0xE0) now carry the body and block it.
- Agent: `walk-to <entry|x,y>` walks there round walls (a path search over the loaded world's
  ground and walls, then the client's own MoveForwardStart/Stop). It found the way into the abbey
  only with a waypoint on its ramp; the search now also checks the ground halfway between points.

- **Weapons, shields, shoulders and helms on the body** (`UnitRenderer.ts`, `CharacterModels.ts`,
  `M2Animation.ts`): the body model's attachment points (M2 header 0xF0), each item's model from
  ItemDisplayInfo (weapons and shields, the shoulder pair, the helm's per-race file through ChrRaces'
  prefix) placed on its point as the bone moves, with its own texture. Held weapons by the
  placement benilla-wotlk traced: drawn in the hands, stowed by the item's sheath type (back, lower
  back, hip, shield on the back); players from their visible items, NPCs from their virtual item
  slots, both through the client's Item.dbc (the gateway's item records now carry display and
  sheath). `ToggleSheath` (Z) sends CMSG_SET_SHEATHED. Checked live: the warrior's two-hander on
  his back, drawn into his right hand with Z. Not yet: the helm hiding hair (HelmetGeosetVisData),
  the "ready" stances with drawn weapons, item glows, NPC shoulders and helms not looked at yet.
  The camera can still end up inside an abbey wall indoors.

- **Water** (`Adt.ts` MH2O, `WaterRenderer.ts`): rivers, lakes, ocean, magma and slime from the
  ADT's MH2O chunks (instances on the MCNK grid, heights, the cells that hold liquid), drawn after
  the opaque world, blended. Kind and animated texture from LiquidType.dbc, colours near and far and
  alpha shallow and deep from the light at the character's place (Light.dbc's river and ocean bands
  in the order Noggit uses, LightParams' alphas). Checked live: the stream south of Northshire (313
  surfaces in the 3 × 3 tiles), Elwynn's olive-dark water. **Stand-in to compare with the native
  client**: how the texture mixes with the colour (the ripples barely show), the depth over which
  colour and alpha change, tiling and frame rate; no reflections or waves; swimming not built.
- Doodad collision got a spatial grid (every query walked all ~5000 placements, which starved the
  agent's path search); frames stay at a median of ~30 ms.
- Agent `walk-to` now crosses ~100 yards round trees and fences (11 waypoints to the stream).

- **Vendors** (`src/world/Merchant.ts`, functions in `ItemApi.ts`): a right click on a vendor (or
  its gossip option) opens the client's MerchantFrame, once the wares' names and icons are known; buy
  (`BuyMerchantItem`, counted in the vendor's stacks as the server expects), sell with a right click
  on a bag item or by dropping it on the window, buy back (the player's buyback fields), the sell
  price in bag tooltips while a vendor is open (OnTooltipAddMoney), repair all, the vendor's errors.
  **Checked live at Bruder Danil**: his six wares with icons and prices, sold the claw (4 copper) and
  the pelt, bought the claw back, "Ihr habt nicht genug Geld." for water, then 200 "Rauer Pfeil" for
  9 copper ("Ihr erhaltet den Gegenstand: [Rauer Pfeil]x200."). Not yet: the repair cost estimate
  (GetRepairAllCost answers 0: DurabilityCosts/DurabilityQuality not read), the repair cursor,
  extended costs (honor, tokens), picking a ware up onto the cursor.

- **Class trainers** (`src/world/Trainer.ts`): the trainer's list (SMSG_TRAINER_LIST) in the
  client's load-on-demand Blizzard_TrainerUI: services under their skill line, state colours,
  costs, level and ability requirements, the type filters, collapsing, the spell's description with
  its numbers, learning (CMSG_TRAINER_BUY_SPELL). **Checked live at Llane Beshere** (the gossip's
  single trainer option is taken by FrameXML itself, as in the client): "Hallo, Krieger! Bereit für
  etwas Training?", Waffen / Verteidigung / Furor, Schlachtruf learnable for 9 copper with its
  description ("… im Umkreis von 30 Metern um 15. Hält 2 Min. lang an."). Learning itself is only
  unit-tested: the character has no money left after the arrows. Fixed on the way: TRAINER_UPDATE
  fired inside ExpandTrainerSkillLine re-entered FrameXML's handler until the C stack overflowed;
  such events now come only on a change and after the call.

- **Death and resurrection** (`src/world/Death.ts`): PLAYER_DEAD, PLAYER_ALIVE, PLAYER_UNGHOST from
  the player's health and ghost flag, the client's DEATH dialog with its release countdown,
  `RepopMe`, the corpse (corpse objects are kept now) and CORPSE_IN_RANGE / _OUT_OF_RANGE within
  39 yards, `RetrieveCorpse` and its delay, resurrection offers (`AcceptResurrect`), the spirit
  healer (CONFIRM_XP_LOSS, `AcceptXPLoss`, `GetResSicknessDuration` by AzerothCore's defaults),
  `IsFalling`. **Checked live**: the warrior let a wolf kill him, lay in his death pose with "6
  Minuten bis zur Freigabe / Geist freilassen" (also after logging in dead), released, came out a
  ghost at Northshire's graveyard, and was brought back by the spirit healer ("Charaktere unter
  Stufe 10 …", Annehmen): 60/60, PLAYER_UNGHOST. The corpse run itself is only unit-tested: the
  agent's path search did not get out of the walled graveyard. Fixed on the way: a create block
  leaves zero fields out, so a dead player has no health field; death and the death pose now read
  that as 0. Not yet: the ghost's grey world and speed, the corpse's body on the ground, soulstones.

- **Frame time: from a 29–33 ms median to 4.2 ms** (max 8 ms) in Northshire. The agent's `perf` now
  splits a frame into Lua, movement, world and interface, and `state` shows the world's CPU time per
  part; that showed terrain (16.6 ms) and buildings (9.6 ms) drawing every chunk and group of the
  3 × 3 tiles. Terrain chunks, building groups and water surfaces are now culled by the view and the
  fog distance, textures already bound are not bound again, and the water's 30 texture frames are
  asked for once per liquid type instead of every frame.

- **Quest markers over heads**: the quest givers' status (SMSG_QUESTGIVER_STATUS and _MULTIPLE,
  asked for on entering the world, for each quest giver coming into view and after quest log
  changes, as the client does) drawn as the client's marker models (Interface\Buttons\TalkToMe.m2,
  TalkToMeQuestionMark.m2, … per status, benilla-wotlk's table) on the unit's overhead attachment
  point, at their own size, turned to face the camera, bobbing. The gateway now serves models under
  `Interface\` too. Checked live: the yellow "!" over Stellvertreter Willem (status 8), McBride with
  the grey "?" (status 5, the kobold quest under way). The low-level (grey trivial) markers wait for
  minimap tracking.

- **The camera indoors**: the pull-in now tests the corners of a box around the eye as well as the
  line to it, uses the camera's own rule for building faces (it passes only MOPY NOCAMCOLLIDE faces,
  where the walking body passes DETAIL ones) and counts doodads. Checked live in the abbey from four
  sides: no more wall across half the screen.

- **Floating combat text** (`src/world/CombatText.ts`): COMBAT_TEXT_UPDATE for what happens to the
  player, from the combat log entries about it, in the argument layout the client's
  Blizzard_CombatText reads (hits and crits, partial resists, blocks and absorbs, misses, heals with
  the healer's name, energize with the power's token, auras gained and lost). Checked live: a wolf's
  bites rise as red "-2" over the warrior. Outgoing damage over targets (the CombatDamage option) is
  another system, not built.

- **The minimap** (`src/render/MinimapDraw.ts`): the map's own minimap tiles (stored names from
  `Textures\Minimap\md5translate.trs`, which the gateway now serves) drawn inside the client's
  Minimap frame, clipped to its circle, north up, the player's arrow turned to the facing; the view's
  radius by zoom as benilla-wotlk traced it (7 down to 2 chunks), the zoom starting from the
  `minimapZoom` CVar. Checked live: Northshire with the abbey's roofs and the paths, zoom buttons
  in and out (the client greys out "+" at the closest). Quest givers' blips from the client's
  ObjectIcons atlas (gold "!" and "?", blue "!"), within 0.8 of the view's radius, as benilla-wotlk
  traced them: Willem's "!" shows beside the abbey. Not yet: tracked creatures and resources, group
  members, the corpse, indoor zooms, the rotating minimap, saving the zoom back to the CVar.

- **The world map** (`src/world/WorldMap.ts`): the client's WorldMapFrame on the engine's map state
  from WorldMapArea.dbc (continents, zones sorted by their German names, SetMapZoom, ZoomOut,
  SetMapToCurrentZone, SetMapByID), `GetPlayerMapPosition` (raid add-ons rely on it) and the
  corpse's position, the explored areas painted from WorldMapOverlay.dbc by the player's explored
  zone bits, the player's arrow frame the engine makes. Checked live: Elwynn's map with Northshire
  Valley painted ("Nordhain"), the arrow at the abbey (0.48, 0.42), "Östliche Königreiche" / "Wald
  von Elwynn" in the menus. Not yet: other units' positions (needs a group), the arrow turning with
  the facing, dungeon levels, landmarks, quest POIs on the map.

- **Melee swings and the ready stance**: every SWING_DAMAGE or SWING_MISSED combat log entry plays
  the attacker's attack animation once (AnimationData 16/17/18 for unarmed, one-handed and
  two-handed by the main-hand item's inventory type), and a unit flagged in combat
  (UNIT_FLAG_IN_COMBAT 0x80000) stands in the matching ready stance (25/26/27) between swings. When a
  model lacks one, it falls back to the unarmed animation. Checked live against a Northshire wolf:
  the warrior holds the sword ready and swings in step with the damage numbers. Not checked: the
  wolf's own bite from the side (the camera was behind the warrior), and off-hand and ranged
  attacks (not built).

- **Spell visuals** (`src/world/SpellVisuals.ts`, `src/world3d/SpellEffects.ts`, `Particles.ts`,
  `M2Effects.ts`, `src/data/SpellVisualTables.ts`): the client's SpellVisual, SpellVisualKit and
  SpellVisualEffectName tables with the columns, slot attachments and stage rules
  benilla-wotlk traced from the 12340 client.
  - **When kits play:**
    - SPELL_START holds the precast kit on the caster until the cast ends or fails.
    - SPELL_GO plays the cast kit, flies the missile (Spell.dbc speed) from the caster's source
      attachment to each target's destination attachment, and plays the impact kit on arrival
      (at once without a missile).
    - The channel kit holds while channelling.
    - An aura shows its state kit (birth, Hold 158, Decay 159) and its state-done kit as it goes.
      A detection aura shows only to a player with that vision (Spell.dbc 221 and the detection
      auras), so a guard's stealth-detection eye stays hidden from a warrior.
    - SMSG_PLAY_SPELL_VISUAL and _IMPACT play a kit once.
  - **Animations:** the caster plays the kit's animation, held while casting.
  - **M2 effects:** batches take their animated colour, transparency and texture scrolling, which
    also improves ordinary models. Particle emitters are simulated as benilla-wotlk traced them:
    plane and sphere spawns, the emitter's 90° frame, gravity, drag, bursts, over-life colour,
    alpha, size and atlas cells, tails, flat quads, model or world space.
  - **Gateway:** it now serves `Particles\` textures, and spell records carry `visual`, `speed`
    and `auraVision`.
  - **Checked live:**
    - The Northshire wolves' "Erkrankt" aura (71764) shows its green disease effect on each wolf.
    - The Hearthstone's precast kit plays while the cast bar runs: green nature glows and leaves
      at both hands, and the casting animation (ReadySpellOmni, 51). It stops when moving breaks
      the cast; a completed cast teleported the character from Goldshire back to the abbey.
    - Effects cost about 0.2 ms of CPU per frame.
  - **Not checked live:** missiles and impacts (no caster nearby; tests cover the packet path),
    channels.
  - **Not built:** ranged weapons' own visuals, missile arcs (SpellMissile), chain beams,
    persistent area effects (dynamic objects), weapon trails, sounds, camera shakes, ribbons,
    spline and model particles, CharProcs (stealth translucency, tints, freezes).

- **Ground effects of dynamic objects**: dynamic objects (a spell's area on the ground) are now kept
  with the other objects. Each shows its spell's persistent area kit, the world effect or else the
  base slot (the client's 0x704b30), looping at its place until it goes. Tested only: there is no
  area caster near Northshire. Not built: the shard emitter (CharProc 9) that scatters debris over
  the radius.

- **The ghost's world and the corpse**, as benilla-wotlk traced them:
  - **Light:** the ghost sees Light.dbc's death slot (4), falling back to clear when unset.
  - **Screen:** the FFXDeath pass greys the drawn world with its blue middle-tone tint
    (`DeathEffect.ts`). The canvas is multisampled, so the frame is resolved by a blit first. The
    reference's blur glow is not built.
  - **Body:** the Ghost aura's (8326) state kit plays Ghost_state.m2, and its CharProc 14 makes the
    body 0.5 translucent, eased over 1 s. CharProc alpha now works for every aura, e.g. stealth's
    0.3.
  - **Corpse:** the corpse is drawn from its own fields (race, look, worn items' displays) lying in
    its death pose; a corpse turned to bones is left out.
  - **Fixed in Death.ts:** coming back to life drops the corpse-range latch with
    CORPSE_OUT_OF_RANGE, as the client does (0x524a30). The RECOVER_CORPSE dialog stayed open
    without it.
  - **Checked live:** died to the wolves and released; the graveyard grey-blue with a translucent
    ghost; jumped the graveyard wall; the corpse lying with its trousers; "Jetzt wiederbeleben?";
    back in colour and opaque at 60 health.
  - **Not checked live:** the dialog fix (seen in the test; it needs another death).
  - **Not built:** the bones model, and the ghost's walk speed and water walking.

- **Area triggers** (`src/world/AreaTriggers.ts`): entering an AreaTrigger.dbc volume sends
  CMSG_AREATRIGGER (after a heartbeat), with the client's rules as benilla-wotlk traced them:
  - spheres inclusive, oriented boxes strict;
  - checked every 100 ms on the current map, the first row in file order, latched until left.
  This is what instance portals, inns and "explore this place" quest objectives need.
  - **Checked live:** in Goldshire the client sent trigger 562 (the inn) and the server answered
    with the rest state (IsResting).
  - **Not checked live:** leaving and coming back. The town's narrow alleys defeat the agent's
    path search; tests cover it.
  - **Not built:** a portal's map change (the loading screen is ready for it).

- **Threat** (`src/world/Threat.ts`): the server's threat lists (SMSG_HIGHEST_THREAT_UPDATE,
  _THREAT_UPDATE, _REMOVE, _CLEAR) kept as the client keeps them, after benilla-wotlk's trace
  (0x741c90 and its helpers):
  - Status per entry, and the percent of the highest's threat capped at 250.
  - The highest's 3/4.
  - The percent to pull, scaled by 1.1 in melee range and 1.3 outside it.
  - UNIT_THREAT_SITUATION_UPDATE and UNIT_THREAT_LIST_UPDATE, fanned out once a frame to the
    tokens naming the unit.
  - UnitThreatSituation, UnitDetailedThreatSituation, GetThreatStatusColor (the colour table
    0xad2d70) and IsThreatWarningEnabled (the threatWarning modes) as the client answers them.
  - **Checked live:** fighting a young wolf, UnitThreatSituation("player") 3; detailed: tanking, 3,
    100 %, raw 255, threat 3040 (AzerothCore's ×100). The client's own PlayerFrame and TargetFrame
    glow red. After the kill the list clears and the glow goes.
  - **Not built:** the aggro sounds, the threat tutorial, the unit tooltip's threat line. Groups
    are needed for anything beyond one player on a list.
- **Unit portraits** (`SetPortraitTexture`, `src/world3d/Portraits.ts`), as benilla-wotlk traced
  the client's: the unit's model frozen at Stand, through the camera its camera lookup names
  first, the diagonal field of view opened fov/√2 on the square, on black and cut round. The model
  cameras are parsed from header 0x110.
  - A portrait is drawn when asked for, and again until all its textures have loaded or its look
    changes.
  - Deviations, both benilla's too: 128² instead of 64², and a fixed light (the native portrait
    light is untraced).
  - **Checked live:** the player frame shows the warrior's face, and the target frame a Northshire
    guard's helmeted head.

- **Nameplates** (the V keys; `src/world/Nameplates.ts`), after benilla-wotlk's trace:
  - **Frames:** each plate is an anonymous Button on WorldFrame, made through the client's own
    Lua API, with the client's regions in creation order (border, glow, name, level, skull, raid
    icon, cast border, shield, icon) and two StatusBar children. Plate add-ons can walk them.
  - **Which units:** shown by the CVars the NAMEPLATES / FRIENDNAMEPLATES bindings set; within
    41 yd; never for critters, non-combat pets or the dead.
  - **Look:** top centre on the head + 2/3 yd. Sizes in fractions of the screen diagonal (plate
    0.1 × 0.025 etc.), text at most 32 px. Bar colour by reaction, level in the con colour, a
    skull for bosses. Other plates at 0x7F alpha while something is targeted; the glow and a
    yellow name on mouseover.
  - **Clicks:** left selects, right interacts. A unit with a plate shows no overhead name.
  - Unlike benilla I kept the reference's level size (0.009) and dim alpha (0x7F); benilla
    changed both for its own look.
  - **Checked live:** V shows "Erkrankter junger Wolf" with its yellow bar and level 1, looking
    like the client's plate. WorldFrame:GetChildren() lists the anonymous Buttons with 9 regions,
    the border first. A plate's :Click() selects the wolf, and the other plate dims to 0.498.
  - **Cast bar:** the target's plate shows its cast (showVKeyCastbar), as benilla-wotlk traced it.
    It fills in orange, turns green when finished or red if it was already at its end, then fades
    over a second; trade skills show none. Tests only: there is no caster near Northshire.
  - **Not built:** channels and the uninterruptible shield on the plate, raid icons, class
    colours, the pet, guardian and totem toggles, overlap seating, the threat text.

- **Channels**: MSG_CHANNEL_START / _UPDATE per unit (AzerothCore SendChannelStart and
  SendChannelUpdate), UNIT_SPELLCAST_CHANNEL_START, _UPDATE and _STOP for the player and the
  target, and UnitChannelInfo, so the client's own channel bars (player, target) and the target's
  nameplate (a draining bar) show them. Tests only: no channelling unit is near Northshire.

- **Macro conditionals** (`SecureCmdOptionParse`, `src/world/MacroConditions.ts`; it was the
  most-called missing engine function, 51 call sites). The 3.3.5a rules: `;` clauses, bracket
  groups OR'ed, conditions AND'ed, `no`, `:a/b`, `target=` / `@`. The common conditions are
  written in Lua over the API they read: combat, exists, dead, harm, help, mod, stance, channeling,
  group, pet, button, bar, bonusbar, vehicleui, equipped and more.
  - **Checked live:** `[combat] A; [nocombat] B` → B; `[@player,nodead] Heal` → Heal, player;
    `[stance:1]` holds in Battle Stance. `/cast [nocombat] Kampfhaltung` typed into chat sends
    CMSG_CAST_SPELL.
  - IsMounted (UNIT_FIELD_MOUNTDISPLAYID) and IsStealthed (an aura of type 16) are built too.
  - **Not built:** indoors, flying, swimming and flyable hold nothing until their engine
    functions exist.

- **The agent tools no longer lose the page during long commands**: the page ran one command at a
  time and stopped polling during a walk, so after 30 s the gateway called it gone and refused every
  command until the walk ended. Commands now run while the page keeps polling, and walk-to waits up
  to 5 minutes. The path search's grid now starts where the character stands. It used to be
  centred between start and goal, so the start could snap into a wall in an alley ("no way
  there"). A test covers it; a walk into the abbey still arrives.

- **The loading screen** (`src/browser/LoadingScreen.ts`), replacing "Loading…" on entering the
  world:
  - The art and bar: the map's art (Map.dbc 57 → LoadingScreens.dbc, the wide art on a wide
    window), the bar from Loading-BarBorder and Loading-BarFill at benilla-wotlk's traced
    fractions.
  - The tip: from GameTips.dbc in the locale, through the `gameTip` cursor CVar (only when
    entering from character select and while showGameTips is on), in FRIZQT__ at the traced size,
    sitting on the bar.
  - Map changes: SMSG_TRANSFER_PENDING raises it, and arriving (SMSG_NEW_WORLD) clears it once the
    new ground is there.
  - Checked live: the Eastern Kingdoms art with "Tipp: Jeder Gastwirt kann Euch jederzeit wieder
    einen neuen Ruhestein geben.", the bar filling, the cover clearing onto Northshire, and
    `gameTip` 90 → 91.
  - Not checked: a map change (it needs a teleport), and how it compares with the native client
    side by side.
  - Not built: input stays live under the cover, and the progress is this client's own steps.

- **Vehicles (in progress, traced so far):**
  - Boarding, live with a temporary Grizzly Bear (`.npc add temp 27131`, CMSG_SPELLCLICK): the server
    sends SMSG_ON_CANCEL_EXPECTED_RIDE_VEHICLE_AURA, SMSG_FORCE_MOVE_ROOT, the ride aura on the
    vehicle, and SMSG_MONSTER_MOVE_TRANSPORT for the player: its GUID, the vehicle's packed GUID, a seat
    byte, then a spline relative to the vehicle. Native: 0x73f590 reads the transport GUID and the seat
    for opcode 0x2ae. CMSG_REQUEST_VEHICLE_EXIT gets the player off again (unroot).
  - The Lua functions read the passenger state (unit +0xf60, seated = 3):
    - UnitInVehicle 0x6133d0, UnitUsingVehicle 0x6134a0, UnitControllingVehicle 0x613570.
    - From Vehicle.dbc (0x613600): UnitHasVehicleUI 0x613740 (flags 0x20000000) and UnitVehicleSkin
      0x6137d0 (+0xb0: "Natural" / "Mechanical").
  - Events (0x749650):
    - UNIT_ENTERING_VEHICLE / UNIT_ENTERED_VEHICLE ("%s%b%s%s%b%d", 0x748810): the unit, the UI flag,
      the skin, a power display name (+0xa8), a flag bit (flags >> 11), the seat's +0x90.
    - UNIT_EXITING_VEHICLE, UNIT_EXITED_VEHICLE (the unit, a name from +0xac).
    - The state machine sits at 0x749f83..0x74a042.
  - **Built (first part):**
    - The create block's vehicle id and a passenger's transport (GUID, offset, seat).
    - Vehicle.dbc and VehicleSeat.dbc.
    - SMSG_MONSTER_MOVE_TRANSPORT boards: UNIT_ENTERING_VEHICLE, then UNIT_ENTERED_VEHICLE once the
      boarding move is over, with the seat's arguments.
    - The player rides at the vehicle's place plus the seat offset.
    - The player's own plain SMSG_MONSTER_MOVE (the jump off) ends the ride: UNIT_EXITING_VEHICLE,
      UNIT_EXITED_VEHICLE.
    - Lua: UnitInVehicle, UnitUsingVehicle, UnitControllingVehicle, UnitHasVehicleUI,
      UnitVehicleSkin, CanExitVehicle, VehicleExit (with its error).
    - A right click on a spell click unit sends CMSG_SPELLCLICK (0x6ddbb0 -> 0x6d2740). A right click
      no longer attacks a neutral creature with NPC flags: the pointer's rule from 0x4f7a50.
  - **Checked live** on the Grizzly Bear (vehicle 53, seat 882, flags 0x0200800e):
    - A right click boarded: CMSG_SPELLCLICK, seated.
    - UnitInVehicle 1, UnitUsingVehicle 1, UnitControllingVehicle false (not a control seat),
      UnitHasVehicleUI false, UnitVehicleSkin "Natural", CanExitVehicle 1.
    - The player stood at the walking bear's place + (0.25, 0, -0.3).
    - VehicleExit left (CMSG_REQUEST_VEHICLE_EXIT; the server's exit move ended the ride), with
      both exit events.
  - **The vehicle's bar** (src/world/PetBar.ts):
    - SMSG_PET_SPELLS (0x5d6b90) gives the controlled unit's 10 bar entries.
    - The bar is active while the player controls that unit and the seat's VehicleAbilityDisplay is
      1 (0x5d4ad0). GetBonusBarOffset is then 5, and slots 121-130 are its spells (0x5a80e0).
    - UseAction there casts as the vehicle: CMSG_PET_CAST_SPELL, aimed at a spot through the targeting
      mode for ground spells. SMSG_PET_CAST_FAILED shows its error.
    - Also built: IsVehicleAimAngleAdjustable / PowerAdjustable, CanSwitchVehicleSeat,
      UnitTargetsVehicleInRaidUI, UnitVehicleSeatCount, GetVehicleUIIndicator(Seat) (VehicleUIIndicator /
      VehicleUIIndSeat.dbc), UnitSwitchToVehicleSeat.
    - **Checked live** on the Antipersonnel Cannon (`.npc add temp 27894`: vehicle 160, seat 2029,
      flags 0x66100b0f):
      - Boarding gave SMSG_CLIENT_CONTROL_UPDATE and SMSG_PET_SPELLS. FrameXML's VehicleMenuBar
        showed with the mechanical art, the pitch and exit buttons, and Raketenschuss
        (INV_Gizmo_RocketLauncher) on its first button.
      - A click on it aimed; a click 6 yards ahead got "too close" (min 10). A spot farther off: the
        cannon cast it there (SMSG_SPELL_START / GO from the cannon at that spot).
      - VehicleExit left; the bonus offset went back to 1 (Battle Stance).
  - **Driving (built, not verified live):**
    - SMSG_CLIENT_CONTROL_UPDATE for another unit hands the movement keys to it (WorldClient.moving).
    - The mover takes the vehicle's place and run speed and sends its movement under the vehicle's
      GUID; the vehicle is drawn where the mover has it.
    - Not verified: the drivable vehicles here are blocked by quest conditions (Steam Tank, Mammoth),
      the faction (Horde Siege Tank, spell click user type 0) or Wintergrasp (Catapult). A GM
      `.cast 46598` on the tank did nothing.
  - **Not built yet:**
    - aiming angle and power;
    - the passenger drawn at the seat's attachment;
    - other units' entering and exiting events;
    - the event name from the seat's +0xa8.
  - The ledger: 297 traced, 126 stubs, 1294 missing. Tests: 240 (238 pass, 2 skipped).

- **Raid window:** SetRaidRosterSelection / GetRaidRosterSelection (0x572bc0 / 0x572c50: the member by
  GUID, its roster index + 1). Live:
  - The raid tab showed Webtest in group 1 and Webzwei (offline) in group 3.
  - Selecting index 1 gave Webzwei; index 9 gave 0.
  - A raid warning showed in RaidWarningFrame and as the chat line "[Schlachtzugswarnung]".

- **Floating damage numbers** (src/world3d/FloatingText.ts), from PlayerName.cpp:
  - Spawning 0x7e5c30: at most four per unit, a third of a yard under the name point.
  - The kinds at 0xaf4748: speed, fade-in, fade-out start, lifetime, two sizes. A hit rises 2 yards
    over 1.5 s, fades in for 150 ms and out after 760 ms.
  - A crit (kind 2) stays put and pops by the curve at 0xa41618 (0.1 -> 2 -> 1 times 0.0275).
  - The damage rule 0x722340: your own or your pet's damage, not on the unit you move. Behind the
    CVars CombatDamage, CombatLogPeriodicSpells, PetMeleeDamage, PetSpellDamage. Spells yellow
    (0xffffde00), a pet's swing 0xffff8400, your swing the default white.
  - Fed from the combat log entries.
  - Live: a swing at a chicken in Goldshire spawned "26" (kind 0, white). A test crit "4567" in yellow
    stood over a horse with its shadow.
  - Not checked: how big they look next to the native client (the size taken as a share of the
    screen's height), the clamp under the screen's top, and the other kinds' words (0x71f990).

- **Floating misses** (0x71f990): COMBAT_TEXT_MISS / DODGE / PARRY / … (the table at 0xadbfdc) in
  kind 3, ABSORB in kind 1 (0xa34c20), with the same gates and colours. Live through the running
  client's combat log: "Ausweichen" white for your own swing, "Immun" yellow for a spell.
- **Instance boot:** SMSG_RAID_GROUP_ONLY (0x286): the reason's game message ERR_RAID_GROUP_* and the
  boot timer (0x513ad0, INSTANCE_BOOT_START / STOP); GetInstanceBootTimeRemaining (0x5162e0). Unit
  tested; not seen live (a GM is not booted).
- **GetSpellPenetration** (0x60e470): minus PLAYER_FIELD_MOD_TARGET_RESISTANCE.
- **Helm and cloak:** ShowingHelm / ShowingCloak (0x51bfd0 / 0x51c040: PLAYER_FLAGS 0x400 / 0x800),
  ShowHelm / ShowCloak (CMSG_SHOWING_HELM / CLOAK when the wish differs). A player model leaves a hidden
  helm or cloak off.
  - Live: a Linen Cloak (`.additem 2570`, now worn) hung on the back. ShowCloak(false) sent the packet,
    the server set the flag and the cloak went off the model; ShowCloak(true) brought it back.
  - The Naxxramas cape could not be worn (level 80).
- **ReloadUI is not built:** a true reload rebuilds the world interface on the running session, which
  our world mount does not allow yet (the language switch logs out and in instead).
- **SetPortraitToTexture** (0x516970 -> 0x619330): a texture file cut round onto a texture, by object or
  by name, with its three errors. Live: the rocket launcher icon round in the player frame's portrait
  (restored after), and the error for an unknown name.
- **Traced, not built:**
  - UnitDefense (the unit's virtual +0x140).
  - GetUnitHealthModifier (0x71b8d0: a hunter's pet 1, else the creature cache's health
    multiplier, record +0x34) and GetUnitManaRegenRateFromSpirit (0x71b9f0).
  - The minimap's group dots: PartyRaidBlips is an 8 x 4 atlas (0x5832f0). Of the producer
    (0x581e80), list 0 takes cells class + 15 and list 1 class - 1, each from a five-member table;
    where the raid's own members come from is not traced yet.

- **Bind-on-equip confirmation:** an unbound item that binds when worn (template Bonding 2, item
  flag 0x1 clear) asks before it goes on.
  - Dragged onto an equipment slot (0x6df890 / 0x6dff90): the move waits as a pending equip (the list
    at 0xc9eb6c, 0x6df850's first free index) and EQUIP_BIND_CONFIRM(index) fires; the item stays on
    the cursor.
  - Right-click / UseContainerItem (0x6dfda6..0x6dfe31): AUTOEQUIP_BIND_CONFIRM (0x110), nothing on the
    cursor; the yes sends CMSG_AUTOEQUIP_ITEM.
  - EquipPendingItem(index) / CancelPendingEquip(index) (0x51a530 / 0x51a5c0 -> 0x6e01a0) send or drop
    it, with their usage errors.
  - Live with a Reinforced Linen Cape (`.additem 2580`, twice): the client's popup "Wenn Ihr diesen
    Gegenstand anlegt, wird er an Euch gebunden sein." for both paths; Abbrechen left everything in
    place, OK sent CMSG_SWAP_INV_ITEM 0e1e (resp. CMSG_AUTOEQUIP_ITEM ff1f) and the cape was worn.
    Webtest now wears one; the bound one and the Linen Cloak are in the backpack.
  - Not built: the can-equip test before asking (0x6dc3f0: level, class, race, skill), so an item the
    player cannot wear asks too and the server refuses it after the yes; the item locks (0x513740).

- **The pet's bar and commands** (src/world/PetApi.ts, over PetBar.ts; Wow.exe PetInfo.cpp):
  - SMSG_PET_SPELLS (0x5d6b90 / 0x5d6900): the pet's GUID, its react and command state (0xc234c8),
    the ten entries; UNIT_PET("player") when the pet changes, PET_BAR_UPDATE; SMSG_PET_MODE (0x5d3630).
  - HasPetUI (0x5d3960: a creature with a pet number; hunter's pet when a hunter made it, 0x71b630),
    PetHasActionBar (0x5d3720: not while the possess or vehicle bar shows, 0xc1e5a0 bit 1 from 0x5d4ad0),
    GetPetActionInfo (0x5d4ec0: spells by name, rank and icon with autocast bits 31 / 30; react states
    and commands as PET_MODE_* / PET_ACTION_* tokens), IsPetAttackAction, GetPetActionsUsable and
    GetPetActionSlotUsable (0x5d3e80 / 0x5d3fd0: owned, not stunned, fleeing or confused, a spell's
    AttributesEx5 exceptions; the gateway now sends AttributesEx5).
  - Orders (0x5d4210): CastPetAction, PetAttack, PetFollow, PetWait, the three react modes,
    PetDismiss as CMSG_PET_ACTION; TogglePetAutocast as CMSG_PET_SET_ACTION (0x5d5d20); PetStopAttack,
    PetAbandon. IsPetAttackActive follows UNIT_FLAG_PET_IN_COMBAT on an owned unit (the flags handler
    0x73c330 -> 0x5d30a0) with PET_ATTACK_START / STOP.
  - PetCanBeAbandoned / Renamed (pet flags in UNIT_FIELD_BYTES_2 byte 2), GetPetExperience,
    GetPetHappiness (PetPersonality.dbc), GetPetIcon (CreatureFamily.dbc field 27), GetPetTimeRemaining.
  - The "pet" unit token (0x60acac: UNIT_FIELD_CHARM, else UNIT_FIELD_SUMMON); unit events now reach
    "pet" too.
  - Live: `.npc tame` on a temporary Diseased Young Wolf (`.npc add temp 299`) gave Webtest a pet
    (Webtest keeps it in the database, `character_pet` slot 100: at the next login the world server
    refuses to summon it ("Unknown type pet 299 is summoned by player class 1", a hunter's pet for a
    warrior), and `.npc tame` answers "Ihr habt bereits einen Begleiter." Removing it needs that row
    deleted: yours to decide). The bar showed Angriff, Folgen,
    Bleiben, Knurren, Wutgeheul, Beißen and the three react states with the client's icons. Defensive
    sent CMSG_PET_ACTION 0x06000001, a right click on Beißen CMSG_PET_SET_ACTION with bit 30, Attack
    at a wolf 0x07000002 and the pet fought (SMSG_ATTACKSTART, damage); PET_ATTACK_START on the order,
    PET_ATTACK_STOP when the wolf died.
  - Not built: a spell's aura cancelled by a second click, spells cast as the controlled unit,
    dragging pet actions (PickupPetAction), the autocast shine, the pet's spellbook and cooldowns,
    partypet / raidpet tokens, a hunter's pet live (Webtest is a warrior, so happiness and experience
    were only unit tested).
- **The unit stat functions, traced** (StatsApi.ts): UnitStat 0x610300, UnitArmor 0x610ec0,
  UnitResistance 0x6101a0, UnitAttackPower / UnitRangedAttackPower 0x610b60 / 0x610ca0, UnitDamage /
  UnitRangedDamage 0x610860 / 0x610550, UnitAttackSpeed 0x610a00 now read any unit (they answered
  for "player" only), with their usage errors.
  - Two of the old guesses were wrong: UnitStat's first value is the stat itself (we gave stat minus
    buffs, which the paper doll then subtracted again: the tooltip's base was off by the buffs), and
    attack power is scaled by UNIT_FIELD_ATTACK_POWER_MULTIPLIER + 1.
  - GetUnitHealthModifier / GetUnitPowerModifier (creature query's multipliers, 1 for a hunter's pet),
    GetUnitMaxHealthModifier (UNIT_FIELD_MAXHEALTHMODIFIER + 1), GetUnitHealthRegenRateFromSpirit
    (the first 50 spirit at gtOCTRegenHP, the rest at gtRegenHPPerSpt) and
    GetUnitManaRegenRateFromSpirit (sqrt(intellect) x spirit x gtRegenMPPerSpt), GetPetSpellBonusDamage.
  - Live: the pet tab shows the wolf's stats (Stärke 22 … Rüstung 391, Schaden 5 - 7, Kraft 30,
    Zauberbonus +3) with no Lua errors; Webtest's health regeneration from 23 spirit 11.19.
  - Not built: the ranged weapon's damage school (taken as physical), other players' off-hand speed;
    the pet tab's 3D model and its portrait (the model frame's SetUnit is still a stub).

- **Cooldowns: the pet's, cleared and held ones** (Casting.ts): SMSG_SPELL_COOLDOWN (0x806dd0) now
  serves the pet too (a store of its own, PET_BAR_UPDATE_COOLDOWN) and takes 0 ms as the spell's own
  recovery; SMSG_CLEAR_COOLDOWN ends a cooldown and SMSG_COOLDOWN_EVENT starts a held one (0x804010 ->
  0x802970), for the player and the pet (before, a cleared cooldown stayed on the bar).
  GetPetActionCooldown (0x5d5280) reads the pet's store, which SMSG_PET_SPELLS' cooldown list also seeds
  (0x5d6b90 -> 0x805b10, unit tested only; not back-dated to the full recovery). Unit tested; live only the packets: with GM
  mode on the server cleared Beißen's cooldown right after the pet used it (SMSG_CLEAR_COOLDOWN with
  the pet's GUID), and the pet was gone before a check with GM mode off.
  Not built: held cooldowns as such (an event starts the spell's recovery now), the recovery's spell
  modifiers.

- **Movement states with their acks** (Mover.ts, WorldClient.ts; Wow.exe 0x7307a0): water walking
  (SMSG_MOVE_WATER_WALK / LAND_WALK, flag 0x10000000), slow fall (FEATHER_FALL / NORMAL_FALL,
  0x20000000), hover (SET / UNSET_HOVER, 0x40000000), may fly (SET / UNSET_CAN_FLY, 0x1000000) set the
  flag and answer the _ACK: packed GUID, counter, MovementInfo, f32 1.0 or 0.0 (0x6ed512; 0x7151f0
  lists the opcodes with the float). SMSG_MOVE_SET_COLLISION_HGT is acknowledged with the height.
  Under slow fall the fall speed stops at 7 yd/s instead of 60.148 (0x986e10, 0xb2d9ec). Before, these
  packets went unanswered.
  - Live: `.cheat waterwalk on / off` and `.gm fly on / off`: SMSG_MOVE_WATER_WALK, LAND_WALK,
    SET_CAN_FLY, UNSET_CAN_FLY each answered with its ACK (counters 2-5, the flag in the MovementInfo,
    1.0 / 0.0 at the end); the server kept the session.
  - Not live: slow fall (`.aura 130` and `.aura 546` did nothing on this server, with no answer) and
    hover. Not built: standing on water, the hover height, flying itself (ascending, pitch).

- **Group dots on the minimap** (MinimapDraw.ts, main.ts): the raid's others outside the player's
  subgroup (0x7f4390) and the party slots, each a cell of Interface\Minimap\PartyRaidBlips (8 x 4,
  0x5832f0): class - 1 for the party, class + 15 for the raid (0x57ff70), 16 units, under the quest
  blips. Where: the unit's own position in sight, else SMSG_PARTY_MEMBER_STATS's when the member is
  online and its zone is on this map (0x7f3f40, AreaTable field 1); the class the unit's, else the
  name query's.
  - Live with Webzwei (raid subgroup 3, `.summon Webzwei`): a tan warrior ring 20 yards north of
    Webtest's arrow at zoom 5 (zoom set back to 3 after).
  - Edge arrows (0x580ec0 / 0x580720) for members beyond 0.8 of the radius (0xa34c18): the whole
    Rotating-MinimapGroupArrow (0x583642) as a 57.6-unit square at 0.8 of the radius toward the member
    (0x4f5130 atan2; the sizes from 0x57dd16..0x57dd73: 0.0225 and 0.055 of the minimap scale), its
    texture turned by the direction less 3π/4 (0xacec64). Live: Webzwei 200 yards north-west (a ghost
    at the graveyard): the arrow on the north-west edge pointing out.
  - Member stats asked for (CMSG_REQUEST_PARTY_MEMBER_STATS): for a member new in the roster whose
    unit is not in sight (party slots 0x52d410, raid RaidInfo.cpp 0x57551d..0x575584) and when a
    member's unit leaves sight (0x6e6020 -> 0x52c760 / 0x573070, its stats start over; a party slot's
    PARTY_MEMBER_DISABLE, PARTY_MEMBER_ENABLE when it comes back, 0x6e1d70). Before, a member out of
    sight at login had no stats at all (level 0, no zone, no dot). Live: at Webtest's login the request
    for Webzwei went out and SMSG_PARTY_MEMBER_STATS_FULL came back with zone and position.
  - Not built: the dots' tooltips, a member a tracked vehicle stands for.

- **GetInstanceInfo / GetInstanceDifficulty** (0x51a8c0 / 0x515750; it was a stub saying "none"): the
  map's name and instance type ("none", "party", "raid", "pvp", "arena", 0xac8074), the instance's
  difficulty + 1 (SMSG_INSTANCE_DIFFICULTY, 0xbd0894), the MapDifficulty.dbc row's difficulty string
  and max players, the dynamic difficulty and Map.dbc flag 0x100.
  - Live: in Elwynn "Östliche Königreiche none 1  0 0 false"; after `.tele NaxxramasInstance`
    "Naxxramas raid 1 10 Spieler 10 0 false", and the minimap's difficulty banner shown with "10".
    Back in Goldshire after. Not unit tested; the banner not seen in a screenshot (the agent's
    screenshot timed out inside Naxxramas).

- **SetUIVisibility** (0x517c20; it was a stub): a flag (0xac80a8, on by default) that the nameplates'
  show test reads (0x72b0a0) and that 0x745140 sets on every object; off, no plates and no names or
  floating text over units (that the floating text goes too is taken, not traced). Live: Alt-Z
  (TOGGLEUI) hid UIParent with the client's notice "Benutzeroberfläche versteckt ..." and turned the
  flag off; again brought both back. Not seen: names vanishing (no named unit was near in the
  Goldshire inn), the plates (no unit test harness for Nameplates).

- **Traced, not built: the world map's dungeon floors** (GetCurrentMapDungeonLevel 0x544fc0,
  GetNumDungeonMapLevels 0x546290, SetDungeonMapLevel 0x547b80, SetMapToCurrentZone 0x547c10 ->
  0x547170). The floors are DungeonMap.dbc rows (map, floor, their own world rectangle; Naxxramas has
  six); the current floor comes from the WMO group the player stands in (0x5439e0, "Dungeon Map Info:
  WMOGroupID = %d DMapID = %d", via DungeonMapChunk.dbc), which our collision does not report yet.
  Also not built: our world map has no instance maps at all (only the four continents and zones).
- **Not built: model frames for units** (PlayerModel:SetUnit for the character and pet windows, the
  dressing room, inspect). The 3D scene for model frames runs only on the glue screens; the world
  interface would need it plus the unit camera fit from Wow.exe.

- **Account data and macros** (AccountData.ts, Macros.ts, MacroApi.ts; before, the client ignored
  account data, and every macro function was missing):
  - Account data (AccountData.cpp): SMSG_ACCOUNT_DATA_TIMES (0x6b94c0: server time, mask, a time
    per type), CMSG_REQUEST_ACCOUNT_DATA for a type the server has and something here reads
    (0x6b92c0), SMSG_UPDATE_ACCOUNT_DATA (0x6b9730: zlib), CMSG_UPDATE_ACCOUNT_DATA (0x6b9100: type,
    the server's time counted up, size, zlib). One store per world connection, so the account's
    times from the character screen reach the world. The page keeps no local cache (the native
    client's WTF files).
  - Macros (UIMacros.cpp): the cache text `MACRO <id> "<name>" <icon>`, body lines, `END` (writer
    0x5668f0, reader 0x567c10), account data 4 (the account's, 36) and 5 (the character's, 18, ids from
    0x1000000), sorted by name into places 1-36 and 37-72 (0x566240), UPDATE_MACROS, saved on each
    change. GetNumMacros, GetMacroInfo, GetMacroBody, GetMacroIndexByName, CreateMacro, EditMacro,
    DeleteMacro (with their usage and failure errors), RunMacro and RunMacroText (0x564db0: each
    line not empty, "-" or "#" as EXECUTE_CHAT_LINE, which FrameXML's MacroEditBox sends as typed).
  - Live: CreateMacro("Hallo", 1, "/sagen ...") uploaded (SMSG_UPDATE_ACCOUNT_DATA_COMPLETE, result
    0); EditMacro to "/sprechen Makro läuft" / "/tanzen" and RunMacro sent CMSG_MESSAGECHAT and
    CMSG_TEXT_EMOTE; after a reload and new login the macro came back from the server; `/macro`'s
    window (Blizzard_MacroUI) showed it with its body and "30/255 Zeichen benutzt".
  - A bug on the way: the world client keyed the store by its scoped session wrapper, not the
    connection, and so read nothing at first.
  - On the action bars: a macro is 0x40000000 | its id (GetActionText 0x5a7d90; a character macro's id
    reaches into the type byte, AzerothCore's 0x41). PickupMacro (0x5674f0), CursorHasMacro, GetCursorInfo
    ("macro", place), PlaceAction / PickupAction with macros, GetActionInfo ("macro", place, 0x5a8f10),
    GetActionText (its name), GetActionTexture (its icon), UseAction runs it. Live: PickupMacro("Hallo")
    and PlaceAction(84) sent CMSG_SET_ACTION_BUTTON 0x40000001; the stance bar's twelfth button showed
    the question mark and "Hallo"; clicking it sent the say and the emote.
  - The icon lists (0x565840): the gateway lists Interface\Icons (new route /v1/<locale>/icons);
    Ability_* and Spell_* make the macro list, INV_* the item list, each led by the question mark,
    sorted with it first, without doubles (0x565630 / 0x564a20 / 0x565550). GetNumMacroIcons,
    GetMacroIconInfo, GetNumMacroItemIcons, GetMacroItemIconInfo ("" past the end). Live: 1104 and
    4505 icons; the macro window's icon picker showed them.
  - A macro's spell or item (0x565c40 -> 0x5650c0; Macros.resolveMacro): the arguments of #show /
    #showtooltip and of the locale's SLASH_CAST, CASTRANDOM, CASTSEQUENCE, USE, USERANDOM, EQUIP and
    EQUIP_TO_SLOT commands, read until one that is not conditional; the first that applies ([conditions]
    through the interface's SecureCmdOptionParse, the same parser as the engine's 0x5f0df0); a slot
    number, an item name, else a spellbook spell ("Name(Rank n)" or the highest). A question-mark
    macro shows its icon (0x566ac0), and the macro's cooldown and usability are its spell's or item's;
    GetMacroSpell / GetMacroItem. Changes and loads refresh the bar's slots holding it (0x5aa920,
    ACTIONBAR_SLOT_CHANGED). Live: "#showtooltip" + "/wirken Heldenhafter Stoß" turned the stance
    bar's button into Heroic Strike's icon (Ability_Rogue_Ambush), also right after a new login;
    GetMacroSpell gave "Heldenhafter Stoß", "Rang 1".
  - Not built: /castsequence's current step (its first is taken), the unit a target= names, the
    re-evaluation when conditions change (target, modifiers: 0x5650c0's "changed" answer), the macro's
    tooltip.
  - StopMacro (0x564b90) ends the running macro's lines (0x564db0 runs while 0xbeaf4c is set and
    restores the outer macro after a nested run); GetRunningMacro (0x564c10), GetRunningMacroButton
    (0x564c70); RunMacro, RunMacroText and UseAction pass their button. Live: "/sprechen eins",
    "/stopmacro", "/sprechen zwei" sent only "eins".
  - Also not built: the other account data types (layout 6, chat 7).

- **Key bindings kept** (Bindings.ts; before, SetBinding lasted one session): the sets of 0x562b80
  (defaults, the account's in account data 2, the character's in 3, the current one), LoadBindings
  (0x564070, the nearest lower set with keys), SaveBindings (0x5640c0, saving the account's also
  makes the character's the same), GetCurrentBindingSet; the text "BINDINGMODE n", "bind KEY COMMAND",
  "modifiedclick ACTION KEYS" (writer 0x55f1b0, reader 0x5641c0).
- **The account data cache** (AccountData.ts): AzerothCore stores the character's account data
  (character_account_data has Webtest's bindings) but tells time 0 for it at login and answers a
  request empty, so it never comes back from the server. The native client keeps WTF cache files and
  compares times (0x6b94c0: local newer is used and uploaded, server newer is asked for, equal is
  used); the page now does the same with the browser's local storage, by account and character.
  - Live: SetBinding("F9", "TOGGLEBACKPACK") and SaveBindings(2) uploaded type 3 (COMPLETE 0); after a
    reload GetCurrentBindingSet() was 2, F9 TOGGLEBACKPACK, and F9 opened the backpack. F9 is back on
    TOGGLEBAG2 (saved to the character's set).
  - Not checked: what the server's empty answer means for another browser (it has no cache: the
    character's keys and macros would not reach it; the account's do).

- **Edit boxes: the caret, line breaks, OnCursorChanged** (Input.ts, Text.ts, UiRenderer.ts):
  - The caret stands where the cursor is (it was a "|" after the text): measured from the text before
    it, wrapped as the box draws. Left, Right, Home and End move it (the box's own keys, 0x967760; in
    alt-arrow-key mode with Alt, as the chat box wants), typed and pasted text goes in there, and
    OnChar fires for what was put in wherever it was.
  - A multi-line box draws from its top and keeps its line breaks (the hidden field is a textarea for
    it; an input dropped them); Enter is a line break there when the box has no OnEnterPressed
    (0x967760, key 0x201).
  - OnCursorChanged(x, y, w, h) (0x9627e0; the layout 0x964d31 places the caret): ahead of
    OnTextChanged and when the caret moves; y negative down from the text's top, h the row.
  - Live: in the chat box "hallo welt", Alt+Left four times, "X": "hallo X|welt"; the macro editor
    took End, Enter and "/tanzen" as a third line, saved it on closing, and raised no Lua error
    (before: 90 from ScrollingEdit_OnUpdate's missing cursorOffset).
  - Not built: selections (shift-arrows, highlight), Up and Down between rows, the caret by a click
    on the text, OnCursorChanged's x and w from the engine (taken from our measure; w 2).

- **CVars kept in the account data** (CVars.ts; before, a changed option lasted one session): the
  engine registers each CVar with flags (0x767fc0 sets them | 1); account data 0 keeps those with
  flags & 0x30 = 0x10 and 1 those with 0x20 (0x529080 registers 0x512890 with each; the filter
  0x767030 leaves out 0x80 and CVars at their default; lines `SET name "value"`, 0x766640). The gateway
  lists them (new route /v1/cvar-scopes: 240 CVars, e.g. cameraDistanceMax the account's,
  nameplateShowEnemies the character's). They are read when the character is in and saved whenever
  one changes (the client marks them and saves later). Live: SetCVar cameraDistanceMax 40 and
  nameplateShowEnemies 1 uploaded types 0 and 1; after a reload both were back; both are on their
  defaults again. Not built: Config.wtf's own CVars (scope 0) are not kept between page loads.

- **Traced, not built: the layout cache** (account data 6, saver 0x5234a0 -> 0x517e00): "Version: 1",
  then for each frame the player placed (flags 0x1000, not 0x80000, with 0x300) its "Frame: <name>",
  "FrameLevel", anchors and size. Moved frames are not kept between sessions yet; nor is the chat
  cache (account data 7).

- **Five small ones** (WorldApi.ts; all were missing): UnitIsFeignDeath (0x60f3d0: a party or raid
  member with UNIT_DYNAMIC_FLAGS 0x20), UnitIsControlling (0x613c90: charm, else summon, set),
  UnitInVehicleControlSeat (0x613700: seat flag 0x800; only the player's seat is known),
  CancelShapeshiftForm (0x726ce0: the form's aura, the one with a shapeshift effect, cancelled),
  CancelItemTempEnchantment(1|2) (0x8021d0: CMSG_CANCEL_TEMP_ENCHANTMENT slot 15 / 16 when an item is
  there). Live: CancelShapeshiftForm sent CMSG_CANCEL_AURA 2457 (Battle Stance; the server keeps a
  warrior's stance), CancelItemTempEnchantment(1) sent slot 15, (3) raised its usage error. Not seen
  live: a feigning hunter (none in the group).
- **SpellCanTargetUnit(unit)** (0x804190 -> 0x803a50): with a spell waiting for a target, whether it
  takes the unit (the same test as the cast's own, SpellRange.canTarget). Live only: nil with no spell
  waiting, and the usage error; no warrior spell waits for a unit click.

- **Both mouse buttons run** (Mover.mouseRun; the owner's report): Wow.exe's input control (0x5fa170)
  counts its bits 0x1 and 0x2 (the two buttons over the world) together as moving (0x600090), and
  their start ends autorun (0x5fa3d1 clears 0x1000); the right button keeps the character turned with
  the camera. Live: both buttons held for 2 s over the world ran 14 yards (7 yd/s) and stopped on
  release. Not built: a click after a long hold without mouse travel still counts as a click.
  - A fix after the owner tried it and it did not run: a browser sends pointerdown only for the first
    button; the second one pressed or let go while another is held comes as a pointermove with other
    `buttons` (chorded buttons). Input now turns each such change into its own press. Live with that
    sequence (down left, move with both, move with left, up): ran, and stopped when the second button
    was let go. The first check had sent two pointerdowns, which a real mouse never does.

## To measure in the native client (your login needed)

1. Whether a creature's name colour follows its reaction towards the player or both directions
   (Northshire's kobolds: their template names no enemies, the player's names the monster group).
   I use both directions now, so kobolds are hostile and the young wolves neutral.
2. Whether a left click on empty ground clears the target.
3. Names above heads: their height on the screen near and far (`/run` can't answer it; a screenshot
   at the default camera distance and one at ~25 yd would), and whether the mouseover unit gets one.
4. A player's tooltip: "Stufe 1 - Mensch, Krieger (Spieler)" and an "Allianz" line?

5. Water: how the river looks (colour, how much of its texture and the bed show); a screenshot of
   the stream south of Northshire at noon would settle the stand-ins in `WaterRenderer.ts`.
6. Unit names: whether NPC names show for the mouseover unit (UnitNameNPC off).
7. Side-by-side screenshots would settle what tonight's work took from traces or guessed:
   - the player and target portraits (their light is a guess);
   - nameplates at your window size (V near the Northshire wolves);
   - the ghost's graveyard (the reference's blur glow is not built);
   - the loading screen with its tip;
   - the Hearthstone's hand glow;
   - the wolves' green disease effect.

## Not built yet (next, roughly in this order)

- Party and raid (a second account is needed: yours to create), raid frames, raid icons, boss
  frames (they need an instance).
- Spell visuals' remaining parts (see above: ground effects, beams, trails, ribbons); outgoing
  damage text over targets.
- Changing maps (instances) end to end, and WMO-only maps. The loading screen and area triggers
  are there. Testing needs a teleport (GM rights for the test account, yours to grant) or a long
  walk to an instance portal.
- The agent's path search in towns: it gets stuck in Goldshire's alleys and inside the walled
  graveyard (a ghost has to jump the wall).
- Group blips on the minimap and map; flight paths; mail, bank, auction house; reputation in the
  reaction rule; mounts; swimming.
- Off-hand and ranged swings; helm hiding hair; the bones corpse model.
- The doodad distance limit is my approximation, not the client's rule yet.

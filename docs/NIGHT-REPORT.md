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

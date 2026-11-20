// Lord Marrowgar training (wotlk-web): the fight played with a raid of player bots (mod-playerbots),
// started at the pull or a few seconds before Bone Storm or Bone Spike Graveyard.
//
// The boss in the room is the real one: a training run gives him TrainingMarrowgarAI, a copy of
// AzerothCore's boss_lord_marrowgar (src/server/scripts/Northrend/IcecrownCitadel) whose only
// differences are the start point (the chosen mechanic comes ~5 s after the pull, then everything
// runs on the original timers), the heroic rule on demand (Bone Spike Graveyard also during Bone
// Storm on normal difficulty), and that a kill or a wipe does not end the encounter. His spells and
// their scripts are AzerothCore's own. Once an instance has a training session the boss keeps the
// training AI (idle between runs); a new run brings a dead boss back. A training kill drops no loot.
//
// Commands (any player in Icecrown Citadel):
//   .mgt raid tank|dps|heal    a ten-player raid of bots around the trainee's role (addclass, epic
//                              gear at the trainee's level, specs for the roles)
//   .mgt raid watch            ten bots, the trainee an invisible, flying spectator
//   .mgt go                    the trainee and the group's bots into Marrowgar's room
//   .mgt fight [pull|storm|spikes] [hc]
//   .mgt stop                  the boss back home, everyone in the group alive and full
//   .mgt safe on|off           the trainee cannot die (on by default)
//   .mgt revive on|off         the fallen get up after a few seconds (on by default)
//   .mgt slots                 who fills which slot of the playbook (answer "slots Name=slot,...")
// The training panel in the browser hears the answers as addon whispers with the prefix WTRAIN
// (nothing shows in the chat): "go", "raid <role> <bots>", "raid ready <bots>", "state <start> <hc>",
// "stop", "lethal <attacker entry> <amount>", "safe <0|1>", "revive <0|1>", "spectate <0|1>",
// "error <code>".

#include "AllCreatureScript.h"
#include "Chat.h"
#include "CommandScript.h"
#include "Creature.h"
#include "CreatureAI.h"
#include "Engine.h"
#include "Json.h"
#include "WotlkTraining.h"
#include "Group.h"
#include "GroupMgr.h"
#include "InstanceScript.h"
#include "Log.h"
#include "Map.h"
#include "MotionMaster.h"
#include "ObjectAccessor.h"
#include "ObjectMgr.h"
#include "Player.h"
#include "PlayerScript.h"
#include "PlayerbotAI.h"
#include "PlayerbotMgr.h"
#include "Spell.h"
#include "ScriptedCreature.h"
#include "SpellAuras.h"
#include "SpellInfo.h"
#include "SpellMgr.h"
#include "UnitScript.h"
#include "WorldPacket.h"
#include "WorldScript.h"
#include <algorithm>
#include <limits>
#include <atomic>
#include <filesystem>
#include <memory>
#include <fstream>
#include <sstream>
#include <cmath>
#include <cstdio>
#include <functional>
#include <map>
#include <set>

using namespace Acore::ChatCommands;

namespace
{
    constexpr uint32 MAP_ICECROWN_CITADEL = 631;
    constexpr uint32 NPC_LORD_MARROWGAR = 36612;
    // What the boss leaves in the room (icecrown_citadel.h; the spikes of boneSpikeSummonId's three
    // summon spells 69062, 72669, 72670).
    constexpr uint32 NPC_COLDFLAME = 36672;
    constexpr uint32 NPC_BONE_SPIKE = 36619;
    constexpr uint32 NPC_BONE_SPIKE_2 = 38711;
    constexpr uint32 NPC_BONE_SPIKE_3 = 38712;
    constexpr uint32 DATA_LORD_MARROWGAR = 0; // icecrown_citadel.h
    // The way into the room (the original's CanAIAttack and Bone Storm's bound: x < -337).
    constexpr float ROOM_EDGE_X = -337.0f;
    // Where .mgt go puts the raid: inside the room, by its entrance (game_tele BossLordMarrowgar).
    Position const ROOM_ENTRANCE = { -358.348f, 2209.58f, 42.3155f, 3.14159f };

    enum Spells : uint32
    {
        SPELL_BONE_SLICE            = 69055,
        SPELL_BONE_STORM            = 69076,
        SPELL_BONE_SPIKE_GRAVEYARD  = 69057,
        SPELL_COLDFLAME_NORMAL      = 69140,
        SPELL_COLDFLAME_BONE_STORM  = 72705,
        SPELL_IMPALED               = 69065,
        SPELL_BERSERK               = 26662,
    };

    enum Texts : uint8
    {
        SAY_AGGRO = 1, SAY_BONE_STORM = 2, SAY_KILL = 4, SAY_DEATH = 5, SAY_BERSERK = 6, EMOTE_BONE_STORM = 7,
    };

    enum Events : uint32
    {
        EVENT_ENABLE_BONE_SLICE = 1,
        EVENT_SPELL_BONE_SPIKE_GRAVEYARD,
        EVENT_SPELL_COLDFLAME,
        EVENT_SPELL_COLDFLAME_BONE_STORM,
        EVENT_WARN_BONE_STORM,
        EVENT_BEGIN_BONE_STORM,
        EVENT_BONE_STORM_MOVE,
        EVENT_END_BONE_STORM,
        EVENT_ENRAGE,
    };

    enum class Start : uint8 { Pull, Storm, Spikes };

    struct Run
    {
        Start start = Start::Pull;
        bool heroicRules = false; // Bone Spike Graveyard also during Bone Storm
        // Between runs: the boss cannot be attacked by players and attacks nobody. The bots stay in
        // the room and would otherwise go on fighting him after Stop (a playerbot attacks what is in
        // reach); a start lifts it.
        bool idle = false;
    };

    Run const IDLE = { Start::Pull, false, true };

    struct Session
    {
        ObjectGuid trainee;
        bool active = false;
        bool autoRevive = true;
        bool safe = true;
        // The run log (MonitorRun): Coldflame hits since the last tick (written by the damage hook on
        // the map's thread, read on the world thread, which never runs beside the map updates), each
        // stack member's ticks away from the stack, and the seconds of the run.
        std::map<ObjectGuid, uint32> coldflameHits;
        std::map<ObjectGuid, uint32> awayTicks;
        uint32 tick = 0;
        uint32 lastStormTick = 0;
        bool heroicRules = false;
        // The countdown before a start (StartCountdown): while it runs nobody can pull him; a pull
        // start has its own phase then ("countdown"). Each start has its own id, so a countdown a Stop
        // or a newer start replaced ends.
        bool counting = false;
        bool pullStart = false;
        bool stormStart = false; // a Bone Storm start: its countdown is already "storm-soon"
        uint32 runId = 0;
    };

    // The bots take the training's places, and the editor hears who fills which slot (defined with
    // the playbook below).
    void EnableTrainingStrategy(Player* master);
    void TellSlots();
    // A start: everyone where that moment of the fight has them, the countdown, then the fight
    // (defined with the playbook below).
    void StartCountdown(Player* trainee, Creature* boss, Run const& run, std::string const& startName);

    // By instance id.
    std::map<uint32, Session> sessions;

    Session* SessionOf(Map const* map)
    {
        if (!map || map->GetId() != MAP_ICECROWN_CITADEL)
            return nullptr;
        auto found = sessions.find(map->GetInstanceId());
        return found == sessions.end() ? nullptr : &found->second;
    }

    Session& SessionFor(Player* player)
    {
        Session& session = sessions[player->GetMap()->GetInstanceId()];
        if (!session.trainee)
            session.trainee = player->GetGUID();
        return session;
    }

    // An addon whisper to the player's own client (the training panel reads it; the chat does not show it).
    void Tell(Player* player, std::string const& text)
    {
        if (!player)
            return;
        WorldPacket data;
        ChatHandler::BuildChatPacket(data, CHAT_MSG_WHISPER, LANG_ADDON, player, player, "WTRAIN\t" + text);
        player->SendDirectMessage(&data);
    }

    bool IsBot(Player* player)
    {
        return player && sPlayerbotsMgr.GetPlayerbotAI(player) != nullptr;
    }

    // The player and the members of his group.
    std::vector<Player*> RaidOf(Player* player)
    {
        std::vector<Player*> list;
        if (Group* group = player->GetGroup())
        {
            for (GroupReference* ref = group->GetFirstMember(); ref; ref = ref->next())
                if (Player* member = ref->GetSource())
                    list.push_back(member);
        }
        else
            list.push_back(player);
        return list;
    }

    void Revive(Player* player)
    {
        if (!player)
            return;
        if (player->GetVehicle())
            player->ExitVehicle();
        if (!player->IsAlive())
        {
            player->ResurrectPlayer(1.0f);
            player->SpawnCorpseBones();
        }
        player->RemoveAurasDueToSpell(SPELL_IMPALED);
        player->SetFullHealth();
        player->SetPower(player->getPowerType(), player->GetMaxPower(player->getPowerType()));
    }

    // A charge on its way to a player whose plan says to jump out of it (defined with the playbook).
    void ReactToCharge(Creature* boss, ObjectGuid target);

    // ---- The boss --------------------------------------------------------------------------

    struct TrainingMarrowgarAI : public ScriptedAI
    {
        TrainingMarrowgarAI(Creature* creature, Run run) : ScriptedAI(creature), _run(run)
        {
            _instance = creature->GetInstanceScript();
        }

        void Reset() override
        {
            events.Reset();
            _boneSlice = false;
            for (ObjectGuid& guid : _lastBoneSliceTargets)
                guid.Clear();
            // Idle: no new combat at all (CombatManager::CanBeginCombat checks IsCombatDisallowed, not
            // the immunity: a bot's attack on an immune boss still began combat), and the immunity
            // ends the combat that is there (Unit::SetImmuneToPC ends the player-controlled refs).
            // No loot from a training kill (owner, 20 Nov 2026): with loot mode 0 Unit::Kill fills
            // no items, generates no money and leaves the corpse unlootable, so no rolls come up.
            me->SetLootMode(0);
            me->SetIsCombatDisallowed(_run.idle);
            me->SetImmuneToPC(_run.idle);
            me->SetReactState(_run.idle ? REACT_PASSIVE : REACT_AGGRESSIVE);
        }

        void JustEngagedWith(Unit* /*who*/) override
        {
            Talk(SAY_AGGRO);
            me->setActive(true);
            DoZoneInCombat();
            if (_instance)
                _instance->SetBossState(DATA_LORD_MARROWGAR, IN_PROGRESS);
            // The original's timers (boss_lord_marrowgar's Reset); the chosen mechanic comes first.
            events.ScheduleEvent(EVENT_ENABLE_BONE_SLICE, 10s);
            events.ScheduleEvent(EVENT_SPELL_COLDFLAME, 5s);
            events.ScheduleEvent(EVENT_ENRAGE, 10min);
            if (_run.start == Start::Spikes)
                events.ScheduleEvent(EVENT_SPELL_BONE_SPIKE_GRAVEYARD, 5s);
            else
                events.ScheduleEvent(EVENT_SPELL_BONE_SPIKE_GRAVEYARD, 10s, 15s);
            if (_run.start == Start::Storm)
                events.ScheduleEvent(EVENT_WARN_BONE_STORM, 5s);
            else
                events.ScheduleEvent(EVENT_WARN_BONE_STORM, 45s, 50s);
        }

        // For the playbook's triggers and reactions (TriggerHolds, ReactToCharge): milliseconds until the
        // Bone Storm cast (EVENT_WARN_BONE_STORM), the charges that arrived in this storm, the player
        // the current charge runs at.
        uint32 StormInMs() const
        {
            // Overdue (he was casting when it came due, so it waits) counts as now.
            Milliseconds const left = events.GetTimeUntilEvent(EVENT_WARN_BONE_STORM);
            if (left == Milliseconds::max())
                return std::numeric_limits<uint32>::max();
            return left.count() <= 0 ? 0 : uint32(left.count());
        }
        uint32 StormChargesArrived() const { return _stormCharges; }
        ObjectGuid StormChargeTarget() const { return _chargeTarget; }

        bool CanAIAttack(Unit const* target) const override
        {
            return target->GetPositionX() < ROOM_EDGE_X; // the main gate
        }

        void SpellHitTarget(Unit* target, SpellInfo const* spell) override
        {
            if (target && (spell->Id == 69055 || spell->Id == 70814)) // Bone Slice (Saber Lash)
                for (ObjectGuid& guid : _lastBoneSliceTargets)
                    if (!guid)
                    {
                        guid = target->GetGUID();
                        break;
                    }
        }

        // The Bone Spike Graveyard script skips the boss's last Bone Slice targets (as the original).
        ObjectGuid GetGUID(int32 id) const override
        {
            return id >= 0 && id <= 2 ? _lastBoneSliceTargets[id] : ObjectGuid::Empty;
        }

        void UpdateAI(uint32 diff) override
        {
            if (!UpdateVictim())
                return;

            events.Update(diff);

            if (me->HasUnitState(UNIT_STATE_CASTING))
                return;

            switch (events.ExecuteEvent())
            {
                case 0:
                    break;
                case EVENT_ENABLE_BONE_SLICE:
                    _boneSlice = true;
                    break;
                case EVENT_SPELL_BONE_SPIKE_GRAVEYARD:
                {
                    bool storm = me->HasAura(SPELL_BONE_STORM);
                    if (IsHeroic() || _run.heroicRules || !storm)
                        me->CastSpell(me, SPELL_BONE_SPIKE_GRAVEYARD, storm);
                    events.Repeat(15s, 20s);
                    break;
                }
                case EVENT_SPELL_COLDFLAME:
                    if (!me->HasAura(SPELL_BONE_STORM))
                        me->CastSpell((Unit*)nullptr, SPELL_COLDFLAME_NORMAL, false);
                    events.Repeat(5s);
                    break;
                case EVENT_SPELL_COLDFLAME_BONE_STORM:
                    me->CastSpell(me, SPELL_COLDFLAME_BONE_STORM, false);
                    break;
                case EVENT_WARN_BONE_STORM:
                    _boneSlice = false;
                    Talk(EMOTE_BONE_STORM);
                    Talk(SAY_BONE_STORM);
                    me->FinishSpell(CURRENT_MELEE_SPELL, false);
                    me->CastSpell(me, SPELL_BONE_STORM, false);
                    me->SetReactState(REACT_PASSIVE);
                    me->GetMotionMaster()->MoveIdle();
                    me->GetMotionMaster()->MovementExpired();
                    events.Repeat(90s, 95s);
                    events.ScheduleEvent(EVENT_BEGIN_BONE_STORM, 3050ms);
                    break;
                case EVENT_BEGIN_BONE_STORM:
                {
                    uint32 duration = RAID_MODE<uint32>(20000, 30000, 20000, 30000);
                    if (Aura* storm = me->GetAura(SPELL_BONE_STORM))
                        storm->SetDuration(int32(duration));
                    events.ScheduleEvent(EVENT_BONE_STORM_MOVE, 0ms);
                    events.ScheduleEvent(EVENT_END_BONE_STORM, Milliseconds(duration + 1));
                    _stormCharges = 0;
                    break;
                }
                case EVENT_BONE_STORM_MOVE:
                {
                    if (me->GetMotionMaster()->GetCurrentMovementGeneratorType() == POINT_MOTION_TYPE)
                    {
                        events.Repeat(1ms);
                        break;
                    }
                    events.Repeat(5s);
                    if (Unit* unit = StormTarget())
                    {
                        me->GetMotionMaster()->MoveCharge(unit->GetPositionX(), unit->GetPositionY(), unit->GetPositionZ(), 25.0f, 1337);
                        _chargeTarget = unit->GetGUID();
                        if (unit->GetGUID() != _loggedCharge)
                            LOG_INFO("module", "mgt-charge {{\"n\":{},\"who\":\"{}\",\"x\":{:.1f},\"y\":{:.1f},\"dist\":{:.1f}}}", _stormCharges + 1, unit->GetName(), unit->GetPositionX(), unit->GetPositionY(), unit->GetExactDist2d(me));
                        _loggedCharge = unit->GetGUID();
                    }
                    break;
                }
                case EVENT_END_BONE_STORM:
                    me->StopMoving();
                    me->GetMotionMaster()->MovementExpired();
                    me->SetReactState(REACT_AGGRESSIVE);
                    DoStartMovement(me->GetVictim());
                    events.CancelEvent(EVENT_BONE_STORM_MOVE);
                    _chargeTarget.Clear();
                    events.ScheduleEvent(EVENT_ENABLE_BONE_SLICE, 10s);
                    if (!IsHeroic() && !_run.heroicRules)
                        events.RescheduleEvent(EVENT_SPELL_BONE_SPIKE_GRAVEYARD, 15s, 20s);
                    break;
                case EVENT_ENRAGE:
                    me->CastSpell(me, SPELL_BERSERK, true);
                    Talk(SAY_BERSERK);
                    break;
            }

            if (me->HasAura(SPELL_BONE_STORM))
            {
                if (_chargeTarget)
                    ReactToCharge(me, _chargeTarget);
                return;
            }

            if (_boneSlice && !me->GetCurrentSpell(CURRENT_MELEE_SPELL))
                DoCastVictim(SPELL_BONE_SLICE);

            if (_boneSlice && me->isAttackReady() && me->GetVictim() && !me->HasUnitState(UNIT_STATE_CASTING) && me->IsWithinMeleeRange(me->GetVictim()))
                for (ObjectGuid& guid : _lastBoneSliceTargets)
                    guid.Clear();

            DoMeleeAttackIfReady();
        }

        void MovementInform(uint32 type, uint32 id) override
        {
            if (type != POINT_MOTION_TYPE || id != 1337)
                return;
            ++_stormCharges;
            _chargeTarget.Clear();
            _loggedCharge.Clear();
            events.ScheduleEvent(EVENT_SPELL_COLDFLAME_BONE_STORM, 0ms);
        }

        void KilledUnit(Unit* victim) override
        {
            if (victim->IsPlayer())
                Talk(SAY_KILL);
        }

        void JustDied(Unit* /*killer*/) override
        {
            Talk(SAY_DEATH);
            // A training kill does not count: the encounter fails instead of being done, and the boss
            // comes back.
            if (_instance)
                _instance->SetBossState(DATA_LORD_MARROWGAR, FAIL);
            me->m_Events.AddEventAtOffset([creature = me]() { creature->Respawn(true); }, 15s);
        }

        void JustReachedHome() override
        {
            if (_instance)
                _instance->SetBossState(DATA_LORD_MARROWGAR, FAIL);
        }

    private:
        // Bone Storm's next charge, as the original picks it: players within 175 yards, inside the
        // room, not the boss's target; the farthest one in ten-player raids, one of the two farthest in 25.
        Unit* StormTarget()
        {
            std::vector<Unit*> targets;
            Unit* victim = me->GetVictim();
            for (auto const& ref : me->GetMap()->GetPlayers())
                if (Player* player = ref.GetSource())
                    if (player->IsAlive() && !player->IsGameMaster() && player->GetExactDist(me) <= 175.0f && player->GetPositionX() <= ROOM_EDGE_X && player != victim)
                        targets.push_back(player);
            if (targets.empty())
            {
                Unit* unit = SelectTarget(SelectTargetMethod::MaxThreat, 0, 175.0f, true);
                if (unit && unit->GetPositionX() > ROOM_EDGE_X)
                {
                    EnterEvadeMode();
                    return nullptr;
                }
                return unit;
            }
            std::sort(targets.begin(), targets.end(), [&](Unit* a, Unit* b) { return a->GetExactDist(me) > b->GetExactDist(me); });
            size_t pick = Is25ManRaid() ? 2 : 1;
            if (targets.size() > pick)
                targets.resize(pick);
            return targets[urand(0, uint32(targets.size() - 1))];
        }

        Run _run;
        uint32 _stormCharges = 0;
        ObjectGuid _chargeTarget;
        ObjectGuid _loggedCharge; // the charge's target, logged once per charge
        InstanceScript* _instance = nullptr;
        bool _boneSlice = false;
        ObjectGuid _lastBoneSliceTargets[3];
    };

    // ---- Running ------------------------------------------------------------------------------

    // Marrowgar's spawns in the world database (one, in the Lord Marrowgar room).
    std::vector<ObjectGuid::LowType> const& BossSpawns()
    {
        static std::vector<ObjectGuid::LowType> spawns = []() {
            std::vector<ObjectGuid::LowType> found;
            for (auto const& [spawnId, data] : sObjectMgr->GetAllCreatureData())
                if (data.id == NPC_LORD_MARROWGAR && data.mapid == MAP_ICECROWN_CITADEL)
                    found.push_back(spawnId);
            return found;
        }();
        return spawns;
    }

    // The boss on this map by his spawn, the living one first. A dead one may be gone entirely: this
    // core takes a dead creature off the map and builds a new one when it respawns (Creature::Respawn
    // outside compatibility mode, Map::ProcessCreatureRespawn), so a search near the player misses him.
    Creature* FindBoss(Map* map)
    {
        Creature* dead = nullptr;
        for (ObjectGuid::LowType spawnId : BossSpawns())
        {
            auto range = map->GetCreatureBySpawnIdStore().equal_range(spawnId);
            for (auto it = range.first; it != range.second; ++it)
            {
                if (it->second->IsAlive())
                    return it->second;
                dead = it->second;
            }
        }
        return dead;
    }

    // Brings a dead boss back: the encounter is no longer done (the core keeps the spawn of a DONE
    // boss down, InstanceScript::IsBossSpawnDone) and the spawn is respawned now. The new creature
    // appears on one of the map's next updates. Answers whether a living boss is already there.
    bool ReviveBoss(Map* map)
    {
        Creature* boss = FindBoss(map);
        if (boss && boss->IsAlive())
            return true;
        if (InstanceScript* instance = map->ToInstanceMap() ? map->ToInstanceMap()->GetInstanceScript() : nullptr)
            if (instance->GetBossState(DATA_LORD_MARROWGAR) == DONE)
                instance->SetBossState(DATA_LORD_MARROWGAR, FAIL);
        if (boss)
            boss->Respawn(true);
        else
            for (ObjectGuid::LowType spawnId : BossSpawns())
                map->ForceCreatureRespawn(spawnId);
        LOG_INFO("module", "mgt: boss revived in instance {}", map->GetInstanceId());
        return false;
    }

    void StopRun(Player* player, Creature* boss)
    {
        // What the run left on the ground goes first: Coldflame keeps burning for its twelve seconds and
        // Bone Spikes keep their riders after the boss evades.
        std::list<Creature*> hazards;
        player->GetCreatureListWithEntryInGrid(hazards, std::vector<uint32>{ NPC_COLDFLAME, NPC_BONE_SPIKE, NPC_BONE_SPIKE_2, NPC_BONE_SPIKE_3 }, 250.0f);
        for (Creature* hazard : hazards)
            hazard->DespawnOrUnsummon();
        if (boss)
        {
            if (!boss->IsAlive())
                ReviveBoss(boss->GetMap());
            else
            {
                // The training AI stays, idle: a kill in a training instance never completes the
                // encounter, and nobody fights him until the next start.
                boss->AIM_Initialize(new TrainingMarrowgarAI(boss, IDLE));
                // Back to his place. The idle AI's Reset has already ended the combat, so this
                // evades whether or not he is still in combat.
                boss->AI()->EnterEvadeMode();
            }
        }
        if (Session* session = SessionOf(player->GetMap()))
        {
            if (session->active)
                LOG_INFO("module", "mgt-run {{\"stop\":{}}}", session->tick);
            session->active = false;
        }
        for (Player* member : RaidOf(player))
            if (member->GetMap() == player->GetMap())
            {
                member->CombatStop(true);
                Revive(member);
            }
    }

    // The bots' tank: a bot whose spec tanks (mod-playerbots' IsTank).
    Player* BotTank(Player* player)
    {
        for (Player* member : RaidOf(player))
            if (member != player && IsBot(member) && member->IsAlive() && member->GetMap() == player->GetMap() && PlayerbotAI::IsTank(member, true))
                return member;
        return nullptr;
    }

    // Where the bots stand is the owner's playbook (PlanFor, below); mod-playerbots only fights.

    // ---- The raid of bots ---------------------------------------------------------------------

    struct Slot { char const* klass; uint8 classId; char const* spec; };

    // Ten players: two tanks, two healers, six damage dealers; the trainee takes one slot of his role,
    // or none when he watches.
    std::vector<Slot> Composition(std::string const& role)
    {
        std::vector<Slot> tanks = { { "warrior", 1, "prot pve" }, { "paladin", 2, "prot pve" } };
        std::vector<Slot> healers = { { "priest", 5, "holy pve" }, { "shaman", 7, "resto pve" } };
        std::vector<Slot> damage = { { "mage", 8, "frost pve" }, { "hunter", 3, "mm pve" }, { "rogue", 4, "combat pve" },
                                     { "warlock", 9, "affli pve" }, { "dk", 6, "frost pve" }, { "druid", 11, "balance pve" } };
        // "watch": all ten are bots, the trainee looks on as an invisible spectator.
        if (role == "tank")
            tanks.pop_back();
        else if (role == "heal")
            healers.pop_back();
        else if (role != "watch")
            damage.pop_back();
        std::vector<Slot> all;
        for (auto const* list : { &tanks, &healers, &damage })
            all.insert(all.end(), list->begin(), list->end());
        return all;
    }

    // Work for the world thread (mod-playerbots' commands touch the database; the map threads must
    // not): run once its time has come, by mgt_worldscript's OnUpdate.
    struct Deferred { uint32 due; std::function<void()> work; };
    std::vector<Deferred> deferred;
    uint32 worldClock = 0;

    void Later(Milliseconds delay, std::function<void()> work)
    {
        deferred.push_back({ worldClock + uint32(delay.count()), std::move(work) });
    }

    // Bots already given a slot (init, spec and gear are done once per bot).
    std::set<ObjectGuid> preparedBots;

    // The master's logged-in bots (mod-playerbots' list for him) into his group, made a raid (ICC
    // takes raid groups only). A bot joins by itself through mod-playerbots' GroupInviteOperation, but
    // not always: with no group to begin with, one bot of nine joined. Bots in another group leave it
    // first (Group::RemoveMember may delete that group, so it is not used afterwards).
    void GatherBots(Player* master, PlayerbotMgr* mgr)
    {
        Group* group = master->GetGroup();
        for (auto it = mgr->GetPlayerBotsBegin(); it != mgr->GetPlayerBotsEnd(); ++it)
        {
            Player* bot = it->second;
            if (!bot || !bot->IsInWorld() || (group && bot->GetGroup() == group))
                continue;
            if (!group)
            {
                group = new Group;
                if (!group->Create(master))
                {
                    delete group;
                    return;
                }
                sGroupMgr->AddGroup(group);
            }
            if (!group->isRaidGroup())
                group->ConvertToRaid();
            if (group->IsFull())
                return;
            if (Group* other = bot->GetGroup())
                other->RemoveMember(bot->GetGUID());
            if (group->AddMember(bot))
                LOG_INFO("module", "mgt: {} joins the raid", bot->GetName());
        }
        if (group && !group->isRaidGroup())
            group->ConvertToRaid();
    }

    // The group's bots to the master through their own summon (mod-playerbots' SummonAction: it clears
    // their movement before teleporting them, which a bare TeleportTo does not); `away` only: the bots
    // on another map (a new bot logs in where its character was made).
    void SummonBots(Player* master, bool away)
    {
        for (Player* member : RaidOf(master))
            if (member != master && IsBot(member) && (!away || member->GetMapId() != master->GetMapId()))
                if (PlayerbotAI* ai = sPlayerbotsMgr.GetPlayerbotAI(member))
                    ai->HandleCommand(CHAT_MSG_WHISPER, "summon", master);
    }

    // Each bot of the group, once logged in: the trainee's level with epic gear (init=epic), the spec
    // of the slot its class fills, and gear for that spec. Bots log in a little later than addclass
    // answers, so this looks again a few times.
    void PrepareBots(ObjectGuid masterGuid, std::vector<Slot> slots, uint32 round)
    {
        Player* master = ObjectAccessor::FindPlayer(masterGuid);
        if (!master)
            return;
        PlayerbotMgr* mgr = sPlayerbotsMgr.GetPlayerbotMgr(master);
        if (!mgr)
            return;
        GatherBots(master, mgr);
        std::vector<Slot> waiting;
        for (Slot const& slot : slots)
        {
            Player* bot = nullptr;
            for (Player* member : RaidOf(master))
                if (member != master && IsBot(member) && member->getClass() == slot.classId && !preparedBots.count(member->GetGUID()))
                {
                    bot = member;
                    break;
                }
            if (!bot)
            {
                waiting.push_back(slot);
                continue;
            }
            preparedBots.insert(bot->GetGUID());
            mgr->HandlePlayerbotCommand(("init=epic " + bot->GetName()).c_str(), master);
            if (PlayerbotAI* ai = sPlayerbotsMgr.GetPlayerbotAI(bot))
            {
                ai->HandleCommand(CHAT_MSG_WHISPER, std::string("talents spec ") + slot.spec, master);
                ai->HandleCommand(CHAT_MSG_WHISPER, "autogear", master);
            }
            LOG_INFO("module", "mgt: bot {} as {} ({})", bot->GetName(), slot.klass, slot.spec);
        }
        if (!waiting.empty() && round < 8)
        {
            Later(5s, [masterGuid, waiting, round]() { PrepareBots(masterGuid, waiting, round + 1); });
            return;
        }
        uint32 bots = 0;
        for (Player* member : RaidOf(master))
            if (IsBot(member))
                ++bots;
        // A raid built in the citadel is a raid in the citadel.
        if (master->GetMapId() == MAP_ICECROWN_CITADEL && !master->IsBeingTeleported())
            SummonBots(master, true);
        EnableTrainingStrategy(master);
        Tell(master, "raid ready " + std::to_string(bots));
    }

    // The spectator (owner, 20 Nov 2026: "mache mich erstmal nur zum unsichtbaren Spectator und lasse
    // mich das ganze immer über Bots sehen"): game master mode (the boss and Bone Storm leave him out,
    // CombatManager::CanBeginCombat; an instance's player limit does not count him), invisible to the
    // others (.gm visible off), and able to fly to watch from above (.gm fly on). Off again for a role.
    void Spectate(Player* player, bool on)
    {
        if (player->IsGameMaster() != on)
            player->SetGameMaster(on);
        player->SetGMVisible(!on);
        player->SetCanFly(on);
        if (on)
        {
            player->CombatStop(true);
            Revive(player);
        }
        Tell(player, std::string("spectate ") + (on ? "1" : "0"));
    }

    // ---- Commands ----------------------------------------------------------------------------

    class mgt_commandscript : public CommandScript
    {
    public:
        mgt_commandscript() : CommandScript("mgt_commandscript") { }

        ChatCommandTable GetCommands() const override
        {
            static ChatCommandTable mgt =
            {
                { "raid",   HandleRaid,   SEC_PLAYER, Console::No },
                { "go",     HandleGo,     SEC_PLAYER, Console::No },
                { "fight",  HandleFight,  SEC_PLAYER, Console::No },
                { "stop",   HandleStop,   SEC_PLAYER, Console::No },
                { "slots",  HandleSlots,  SEC_PLAYER, Console::No },
                { "safe",   HandleSafe,   SEC_PLAYER, Console::No },
                { "revive", HandleRevive, SEC_PLAYER, Console::No },
            };
            static ChatCommandTable root = { { "mgt", mgt } };
            return root;
        }

        // .mgt raid tank|dps|heal|watch: the bots for the other nine places (mod-playerbots' addclass),
        // or for all ten while the trainee watches as a spectator.
        static bool HandleRaid(ChatHandler* handler, std::string role)
        {
            Player* player = handler->GetSession()->GetPlayer();
            if (role != "tank" && role != "dps" && role != "heal" && role != "watch")
            {
                Tell(player, "error unknown-role");
                return true;
            }
            Spectate(player, role == "watch");
            PlayerbotMgr* mgr = sPlayerbotsMgr.GetPlayerbotMgr(player);
            if (!mgr)
            {
                Tell(player, "error no-playerbots");
                return true;
            }
            // Members who are not online (bots of an earlier run after a restart) leave the group first,
            // so the new raid has its ten places.
            // Group::RemoveMember disbands and deletes the group when it falls below two members (and
            // answers false): the group is looked up again for each removal and the removals end there.
            // Removing on through the old pointer wrote into freed memory, and the next bot to log in
            // crashed in its aura lists.
            if (Group* group = player->GetGroup())
            {
                std::vector<ObjectGuid> gone;
                for (Group::MemberSlot const& member : group->GetMemberSlots())
                    if (!ObjectAccessor::FindConnectedPlayer(member.guid))
                        gone.push_back(member.guid);
                for (ObjectGuid const& guid : gone)
                {
                    Group* current = player->GetGroup();
                    if (!current || !current->RemoveMember(guid))
                        break;
                }
            }
            // The master's bots already there keep a place of their class (a class fills one place in
            // every composition, with the same spec); the others leave the raid and log out (a tank
            // bot when the trainee becomes the tank). Only the places left open get a new bot.
            std::vector<Slot> slots = Composition(role);
            std::vector<Slot> open = slots;
            std::vector<ObjectGuid> spare;
            for (auto it = mgr->GetPlayerBotsBegin(); it != mgr->GetPlayerBotsEnd(); ++it)
            {
                Player* bot = it->second;
                if (!bot)
                    continue;
                auto place = std::find_if(open.begin(), open.end(), [bot](Slot const& slot) { return slot.classId == bot->getClass(); });
                if (place != open.end())
                    open.erase(place);
                else
                    spare.push_back(bot->GetGUID());
            }
            for (ObjectGuid const& botGuid : spare)
            {
                if (Group* group = player->GetGroup())
                    if (group->IsMember(botGuid) && group->GetMembersCount() > 2)
                        group->RemoveMember(botGuid);
                preparedBots.erase(botGuid);
                mgr->LogoutPlayerBot(botGuid);
                LOG_INFO("module", "mgt: bot {} leaves (no place for its class)", botGuid.ToString());
            }
            for (Slot const& slot : open)
                for (std::string const& line : mgr->HandlePlayerbotCommand((std::string("addclass ") + slot.klass).c_str(), player))
                    LOG_INFO("module", "mgt: addclass {}: {}", slot.klass, line);
            Tell(player, "raid " + role + " " + std::to_string(slots.size()));
            ObjectGuid guid = player->GetGUID();
            // The bots that stay are prepared already; only the new ones get init, spec and gear.
            Later(5s, [guid, open]() { PrepareBots(guid, open, 0); });
            return true;
        }

        // Into Marrowgar's room by its entrance, alive and full; the group's bots follow a few seconds
        // later through their own summon (mod-playerbots' SummonAction: it clears their movement
        // before teleporting them, which a bare TeleportTo does not).
        static bool HandleGo(ChatHandler* handler)
        {
            Player* player = handler->GetSession()->GetPlayer();
            Revive(player);
            player->TeleportTo(MAP_ICECROWN_CITADEL, ROOM_ENTRANCE.GetPositionX(), ROOM_ENTRANCE.GetPositionY(), ROOM_ENTRANCE.GetPositionZ(), ROOM_ENTRANCE.GetOrientation(), TELE_TO_GM_MODE);
            ObjectGuid guid = player->GetGUID();
            Later(3s, [guid]() {
                Player* master = ObjectAccessor::FindPlayer(guid);
                if (!master || master->IsBeingTeleported())
                    return;
                // The instance has a training session from here on: the boss turns idle on his next
                // update (mgt_allcreaturescript) before the bots arrive, so they cannot pull him early.
                if (master->GetMapId() == MAP_ICECROWN_CITADEL)
                    SessionFor(master);
                SummonBots(master, false);
                EnableTrainingStrategy(master);
            });
            Tell(player, "go");
            return true;
        }

        // .mgt fight [pull|storm|spikes] [hc]
        static bool HandleFight(ChatHandler* handler, Optional<std::string> first, Optional<std::string> second)
        {
            Player* player = handler->GetSession()->GetPlayer();
            if (player->GetMapId() != MAP_ICECROWN_CITADEL)
            {
                Tell(player, "error not-in-icc");
                return true;
            }
            Run run;
            std::string startName = "pull";
            for (Optional<std::string> const* arg : { &first, &second })
            {
                if (!*arg)
                    continue;
                if (**arg == "hc")
                    run.heroicRules = true;
                else if (**arg == "storm")
                {
                    run.start = Start::Storm;
                    startName = "storm";
                }
                else if (**arg == "spikes")
                {
                    run.start = Start::Spikes;
                    startName = "spikes";
                }
            }
            SessionFor(player);
            StartRun(player->GetGUID(), run, startName, 0);
            return true;
        }

        // A new run: a boss killed in an earlier one comes back first (a new creature, a moment
        // later: this looks again each half second, for up to ten seconds). Then StartCountdown.
        static void StartRun(ObjectGuid playerGuid, Run run, std::string startName, uint32 tries)
        {
            Player* player = ObjectAccessor::FindPlayer(playerGuid);
            if (!player || player->GetMapId() != MAP_ICECROWN_CITADEL)
                return;
            Creature* boss = FindBoss(player->GetMap());
            if (!boss || !boss->IsAlive())
            {
                if (tries == 0)
                {
                    StopRun(player, boss); // revives a dead boss
                    if (!boss)
                        ReviveBoss(player->GetMap());
                }
                if (tries >= 20)
                {
                    Tell(player, "error no-boss");
                    return;
                }
                Later(500ms, [playerGuid, run, startName, tries]() { StartRun(playerGuid, run, startName, tries + 1); });
                return;
            }
            StartCountdown(player, boss, run, startName);
        }

        // .mgt slots: who fills which slot of the playbook, for the tactics editor ("slots ...").
        static bool HandleSlots(ChatHandler* handler)
        {
            SessionFor(handler->GetSession()->GetPlayer());
            TellSlots();
            return true;
        }

        static bool HandleStop(ChatHandler* handler)
        {
            Player* player = handler->GetSession()->GetPlayer();
            if (player->GetMapId() == MAP_ICECROWN_CITADEL)
            {
                Creature* boss = FindBoss(player->GetMap());
                StopRun(player, boss);
                if (!boss)
                    ReviveBoss(player->GetMap());
            }
            else
                StopRun(player, nullptr);
            Tell(player, "stop");
            return true;
        }

        static bool HandleSafe(ChatHandler* handler, std::string value)
        {
            Player* player = handler->GetSession()->GetPlayer();
            bool on = value == "on" || value == "1";
            SessionFor(player).safe = on;
            Tell(player, std::string("safe ") + (on ? "1" : "0"));
            return true;
        }

        static bool HandleRevive(ChatHandler* handler, std::string value)
        {
            Player* player = handler->GetSession()->GetPlayer();
            bool on = value == "on" || value == "1";
            SessionFor(player).autoRevive = on;
            Tell(player, std::string("revive ") + (on ? "1" : "0"));
            return true;
        }
    };

    // ---- Dying during a run -----------------------------------------------------------------

    class mgt_playerscript : public PlayerScript
    {
    public:
        mgt_playerscript() : PlayerScript("mgt_playerscript", { PLAYERHOOK_ON_PLAYER_JUST_DIED }) { }

        // The fallen (the trainee and the bots) get up again a few seconds later where they fell.
        void OnPlayerJustDied(Player* player) override
        {
            Session* session = SessionOf(player->GetMap());
            if (!session || !session->active || !session->autoRevive)
                return;
            ObjectGuid guid = player->GetGUID();
            player->m_Events.AddEventAtOffset([guid]() {
                if (Player* fallen = ObjectAccessor::FindPlayer(guid))
                    if (Session* now = SessionOf(fallen->GetMap()); now && now->active)
                        Revive(fallen);
            }, 6s);
        }
    };

    // Safe mode: a hit that would kill the trainee takes nothing and the trainee is full again (the
    // combat log still shows the whole hit; the panel hears "lethal <attacker entry> <amount>").
    class mgt_unitscript : public UnitScript
    {
    public:
        mgt_unitscript() : UnitScript("mgt_unitscript", true, { UNITHOOK_ON_DAMAGE }) { }

        void OnDamage(Unit* attacker, Unit* victim, uint32& damage) override
        {
            Player* player = victim ? victim->ToPlayer() : nullptr;
            if (!player)
                return;
            // The run log counts Coldflame on each player (the fire's damage comes from the Coldflame
            // creature).
            if (attacker && attacker->GetEntry() == NPC_COLDFLAME)
                if (Session* watched = SessionOf(player->GetMap()); watched && watched->active)
                    ++watched->coldflameHits[player->GetGUID()];
            if (damage < player->GetHealth())
                return;
            Session* session = SessionOf(player->GetMap());
            if (!session || !session->active || !session->safe || session->trainee != player->GetGUID())
                return;
            Tell(player, "lethal " + std::to_string(attacker ? attacker->GetEntry() : 0) + " " + std::to_string(damage));
            damage = 0;
            player->SetFullHealth();
        }
    };
}

namespace
{
    // A boss that respawns (a new creature in this core, with AzerothCore's AI) in an instance with a
    // training session gets the idle training AI at the end of his first update (Creature::Update's
    // last step, on the map's thread), so no kill there ever completes the encounter.
    class mgt_allcreaturescript : public AllCreatureScript
    {
    public:
        mgt_allcreaturescript() : AllCreatureScript("mgt_allcreaturescript") { }

        void OnAllCreatureUpdate(Creature* creature, uint32 /*diff*/) override
        {
            if (creature->GetEntry() != NPC_LORD_MARROWGAR || !creature->IsAlive() || !SessionOf(creature->GetMap()))
                return;
            if (dynamic_cast<TrainingMarrowgarAI*>(creature->AI()))
                return;
            creature->AIM_Initialize(new TrainingMarrowgarAI(creature, IDLE));
            LOG_INFO("module", "mgt: training AI on the boss in instance {}", creature->GetInstanceId());
        }
    };

    // ---- The playbook ------------------------------------------------------------------------
    //
    // The owner's plan for the boss (server/playbooks/marrowgar.json, made with the tactics editor,
    // src/browser/PlaybookEditor.ts; mounted read-only at PLAYBOOK_PATH, read again when it changes).
    // The bots follow it through mod-playerbots' "wotlk training" strategy
    // (server/patches/mod-playerbots-training.patch, src/Ai/Training): while a run owns a bot its own
    // movement waits and it goes where PlanFor says.
    //
    // Slots: named places the owner makes ("Main tank", "Bait 2", "Melee"), each with who fills it:
    // a role (tank, healer, hunter, melee, ranged: by spec), optionally only the n-th of that role
    // (by GUID order), a class, or a player by name. A bot takes the first slot in the list that wants
    // it. Phases: in list order, the first whose trigger ("when") holds is the one played; the
    // triggers are this boss's (TriggerHolds). A slot's place in a phase:
    // - fixed: a spot in the room; boss: yards and degrees from the way he faces his tank (0 in front,
    //   180 in his back, 90 his left; mirrored where that side is no floor);
    // - spread: the slot's players evenly on a circle of `radius` round a spot or round the boss
    //   (`center` "point" with `at`, or "boss" with distance and angle);
    // - stay: where the bot stood as the phase began; same: as another slot; same-phase: as this slot
    //   in another phase.

    char const* PLAYBOOK_PATH = "/azerothcore/playbooks/marrowgar.json";

    struct Placement
    {
        std::string mode;
        float x = 0.0f, y = 0.0f, distance = 0.0f, angle = 0.0f, radius = 0.0f;
        std::string as, phase, center;
        // A reaction: "disengage" jumps out of a Bone Storm charge at this player once the boss is
        // `reactDistance` yards away.
        std::string react;
        float reactDistance = 0.0f;
        // A tank's: while it holds the boss's aggro and he stands more than 4 yd off the playbook's
        // middle (after Bone Storm, or after a damage dealer pulled him away), it draws him back first.
        bool holdBoss = false;
        float holdOff = 10.0f;   // ...when he stands more than this many yards off the middle
        float tolerance = 0.0f;  // moves only when more than this many yards off its spot (0: the mode's own)
    };

    struct SlotRule
    {
        std::string id, role, klass, name;
        int index = 0;
    };

    struct PlanPhase
    {
        std::string id, when, difficulty; // difficulty: "", "normal" or "heroic"
        float lead = 5.0f;                 // storm-soon: seconds before the cast; pull: its seconds
        std::map<std::string, Placement> places;
    };

    struct Playbook
    {
        std::vector<SlotRule> slots;
        std::vector<PlanPhase> phases;
        std::set<uint32> hazards;
        float middleX = -401.4f, middleY = 2211.1f; // where the boss is held ("middle")
        // Where the raid waits for a pull ("entrance"): outside the room's door (game object 201857,
        // Lord Marrowgar's Entrance, at -338.1 2211.5), out of his reach.
        float entranceX = -331.0f, entranceY = 2211.1f;
        // mod-playerbots' own movement actions that may still move a bot in a run, by name ("allow";
        // default: only stepping out of ground effects). Everything else that moves is refused.
        std::set<std::string> allow = { "avoid aoe" };
    };

    std::shared_ptr<Playbook const> playbook;
    std::filesystem::file_time_type playbookTime;

    Placement ReadPlacement(TrainingJson::Value const& place)
    {
        Placement p;
        p.mode = place.str("mode", "stay");
        if (TrainingJson::Value const* at = place.get("at"); at && at->array.size() >= 2)
        {
            p.x = float(at->array[0].number);
            p.y = float(at->array[1].number);
        }
        p.distance = float(place.num("distance", 0.0));
        p.angle = float(place.num("angle", 0.0));
        p.radius = float(place.num("radius", 0.0));
        p.as = place.str("as", "");
        p.phase = place.str("phase", "");
        p.center = place.str("center", "point");
        p.react = place.str("react", "");
        p.reactDistance = float(place.num("reactDistance", 12.0));
        if (TrainingJson::Value const* hold = place.get("holdBoss"))
            p.holdBoss = hold->boolean;
        p.holdOff = float(place.num("holdOff", 10.0));
        p.tolerance = float(place.num("tolerance", 0.0));
        return p;
    }

    void TellSlots(); // the trainees' editors hear who fills which slot (below)

    // Read on the world thread; the bots' AI reads it on the map threads through an atomic pointer swap.
    void LoadPlaybook()
    {
        std::error_code error;
        auto const time = std::filesystem::last_write_time(PLAYBOOK_PATH, error);
        if (error || (std::atomic_load(&playbook) && time == playbookTime))
            return;
        playbookTime = time;
        try
        {
            std::ifstream file(PLAYBOOK_PATH);
            std::stringstream text;
            text << file.rdbuf();
            std::string const content = text.str();
            TrainingJson::Value const root = TrainingJson::Parser(content).parse();
            auto book = std::make_shared<Playbook>();
            if (TrainingJson::Value const* allow = root.get("allow"))
            {
                book->allow.clear();
                for (TrainingJson::Value const& name : allow->array)
                    book->allow.insert(name.string);
            }
            if (TrainingJson::Value const* entrance = root.get("entrance"); entrance && entrance->array.size() >= 2)
            {
                book->entranceX = float(entrance->array[0].number);
                book->entranceY = float(entrance->array[1].number);
            }
            if (TrainingJson::Value const* middle = root.get("middle"); middle && middle->array.size() >= 2)
            {
                book->middleX = float(middle->array[0].number);
                book->middleY = float(middle->array[1].number);
            }
            if (TrainingJson::Value const* hazards = root.get("hazards"))
                for (TrainingJson::Value const& entry : hazards->array)
                    book->hazards.insert(uint32(entry.number));
            if (TrainingJson::Value const* slots = root.get("slots"))
                for (TrainingJson::Value const& slot : slots->array)
                {
                    SlotRule rule;
                    rule.id = slot.str("id", "");
                    if (TrainingJson::Value const* who = slot.get("who"))
                    {
                        rule.role = who->str("role", "");
                        rule.klass = who->str("class", "");
                        rule.name = who->str("name", "");
                        rule.index = int(who->num("index", 0.0));
                    }
                    if (!rule.id.empty())
                        book->slots.push_back(rule);
                }
            TrainingJson::Value const* phases = root.get("phases");
            if (!phases)
                throw std::runtime_error("no phases");
            for (TrainingJson::Value const& phase : phases->array)
            {
                PlanPhase p;
                p.id = phase.str("id", "");
                p.when = phase.str("when", p.id);
                p.difficulty = phase.str("difficulty", "");
                p.lead = float(phase.num("lead", 5.0));
                TrainingJson::Value const* places = phase.get("places");
                if (!places)
                    places = phase.get("roles"); // version 1
                if (places)
                    for (size_t i = 0; i < places->keys.size(); ++i)
                        p.places[places->keys[i]] = ReadPlacement(places->values[i]);
                book->phases.push_back(p);
            }
            std::atomic_store(&playbook, std::shared_ptr<Playbook const>(book));
            LOG_INFO("module", "mgt-playbook {{\"loaded\":\"{}\",\"slots\":{},\"phases\":{}}}", PLAYBOOK_PATH, book->slots.size(), book->phases.size());
            TellSlots();
        }
        catch (std::exception const& e)
        {
            LOG_ERROR("module", "mgt-playbook {{\"error\":\"{}\"}}", e.what());
        }
    }

    // The way he faces for boss-relative places: from his target (the tank) to him, not his own
    // facing: spell_marrowgar_coldflame turns him to each Coldflame's target every 5 seconds. Without
    // a target, his facing.
    float Facing(Creature* boss)
    {
        if (Unit* victim = boss->GetVictim())
            if (victim->GetExactDist2d(boss) > 0.5f)
                return victim->GetAngle(boss) + float(M_PI);
        return boss->GetOrientation();
    }

    bool SpikeStands(Creature* boss)
    {
        std::list<Creature*> spikes;
        boss->GetCreatureListWithEntryInGrid(spikes, std::vector<uint32>{ NPC_BONE_SPIKE, NPC_BONE_SPIKE_2, NPC_BONE_SPIKE_3 }, 150.0f);
        for (Creature* spike : spikes)
            if (spike->IsAlive())
                return true;
        return false;
    }

    // Marrowgar's triggers, the ones the playbook's "triggers" names for the editor. The storm's are
    // read from the training AI: the time to its cast (EVENT_WARN_BONE_STORM), the cast, the aura and
    // the charges that arrived.
    bool TriggerHolds(PlanPhase const& phase, Session const& session, Creature* boss)
    {
        std::string const& when = phase.when;
        bool const storm = boss->HasAura(SPELL_BONE_STORM);
        Spell const* casting = boss->GetCurrentSpell(CURRENT_GENERIC_SPELL);
        bool const stormCast = casting && casting->GetSpellInfo()->Id == SPELL_BONE_STORM;
        auto* ai = dynamic_cast<TrainingMarrowgarAI*>(boss->AI());
        if (when == "normal")
            return true;
        if (when == "countdown")
            return session.counting && session.pullStart;
        if (when == "pull") // the phase's first seconds of the fight ("lead")
            return boss->IsInCombat() && float(session.tick) <= phase.lead;
        if (when == "storm-soon")
            return (session.counting && session.stormStart) || stormCast || (!storm && boss->IsInCombat() && ai && ai->StormInMs() <= uint32(phase.lead * 1000.0f));
        if (when == "storm-cast")
            return stormCast;
        if (when == "storm-first")
            return storm && ai && ai->StormChargesArrived() == 0;
        if (when == "storm")
            return storm;
        if (when == "after-storm")
            return !storm && session.lastStormTick != 0 && session.tick <= session.lastStormTick + 10;
        if (when == "spikes")
            return SpikeStands(boss);
        return false;
    }

    bool Heroic(Session const& session, Creature* boss)
    {
        return session.heroicRules || boss->GetMap()->IsHeroic();
    }

    PlanPhase const* ActivePhase(Playbook const& book, Session const& session, Creature* boss)
    {
        bool const heroic = Heroic(session, boss);
        for (PlanPhase const& phase : book.phases)
            if ((phase.difficulty.empty() || (phase.difficulty == "heroic") == heroic) && TriggerHolds(phase, session, boss))
                return &phase;
        return nullptr;
    }

    // Marrowgar's phases as the run log names them (independent of the playbook).
    std::string PhaseOf(Creature* boss)
    {
        if (boss->HasAura(SPELL_BONE_STORM))
            return "storm";
        return SpikeStands(boss) ? "spikes" : "normal";
    }

    std::string BaseRole(Player* bot)
    {
        if (PlayerbotAI::IsTank(bot, true))
            return "tank";
        if (PlayerbotAI::IsHeal(bot, true))
            return "healer";
        if (bot->getClass() == CLASS_HUNTER)
            return "hunter";
        return PlayerbotAI::IsMelee(bot, true) ? "melee" : "ranged";
    }

    std::string ClassName(uint8 classId)
    {
        static char const* const names[] = { "", "warrior", "paladin", "hunter", "rogue", "priest", "deathknight", "shaman", "mage", "warlock", "", "druid" };
        return classId < 12 ? names[classId] : "";
    }

    // Who fills which slot: each bot of the trainee's raid (on his map) takes the first slot that wants
    // it; a slot with an index takes only the n-th player of its role (all of the role in GUID order).
    struct Assignment
    {
        std::map<ObjectGuid, std::string> slotOf;
        std::map<std::string, std::vector<ObjectGuid>> members; // in GUID order, for spread
    };

    Assignment Assign(Playbook const& book, Player* trainee)
    {
        Assignment out;
        std::vector<Player*> bots;
        for (Player* member : RaidOf(trainee))
            if (member != trainee && member->GetMap() == trainee->GetMap() && IsBot(member))
                bots.push_back(member);
        std::sort(bots.begin(), bots.end(), [](Player* a, Player* b) { return a->GetGUID() < b->GetGUID(); });
        std::map<ObjectGuid, std::string> role;
        for (Player* bot : bots)
            role[bot->GetGUID()] = BaseRole(bot);
        auto wants = [&](SlotRule const& rule, Player* bot) {
            return (rule.role.empty() || role[bot->GetGUID()] == rule.role) && (rule.klass.empty() || ClassName(bot->getClass()) == rule.klass) &&
                (rule.name.empty() || bot->GetName() == rule.name);
        };
        for (SlotRule const& rule : book.slots)
        {
            int nth = 0;
            for (Player* bot : bots)
            {
                if (!wants(rule, bot))
                    continue;
                ++nth;
                if (rule.index > 0 && nth != rule.index)
                    continue;
                if (out.slotOf.count(bot->GetGUID()))
                    continue;
                out.slotOf[bot->GetGUID()] = rule.id;
                out.members[rule.id].push_back(bot->GetGUID());
            }
        }
        return out;
    }

    // Where each bot stood when a phase began, for "stay" (written by the bots' AI on the map thread).
    std::map<ObjectGuid, std::pair<std::string, Position>> stayAt;
    // Where a tank draws the boss back to the middle from (PlanFor, holdBoss), fixed per hold.
    std::map<ObjectGuid, Position> holdAt;
    std::map<ObjectGuid, uint32> holdEnded; // the session second its last walk ended
    std::map<ObjectGuid, uint32> holdBegan; // ...and began (a walk ends after 8 s: a spot it cannot reach)

    struct PlanSpot
    {
        std::string slot, role, phase, mode, react;
        float reactDistance = 0.0f;
        Position spot;
        float leash = 3.0f;
    };

    // The trainee whose run owns this bot, if any.
    Player* OwnerOf(Player* bot)
    {
        Session* session = SessionOf(bot->GetMap());
        if (!session || !session->active)
            return nullptr;
        Player* trainee = ObjectAccessor::FindPlayer(session->trainee);
        if (!trainee || trainee == bot || trainee->GetMap() != bot->GetMap() || !bot->GetGroup() || bot->GetGroup() != trainee->GetGroup())
            return nullptr;
        return trainee;
    }

    bool PlanFor(Player* bot, Player* trainee, PlanSpot& out)
    {
        std::shared_ptr<Playbook const> book = std::atomic_load(&playbook);
        Session* session = SessionOf(bot->GetMap());
        Creature* boss = book && session ? FindBoss(bot->GetMap()) : nullptr;
        if (!boss || !boss->IsAlive())
            return false;
        PlanPhase const* active = ActivePhase(*book, *session, boss);
        if (!active)
            return false;
        out.phase = active->id;
        out.role = BaseRole(bot);
        Assignment const assignment = Assign(*book, trainee);
        auto slotIt = assignment.slotOf.find(bot->GetGUID());
        if (slotIt == assignment.slotOf.end())
            return false;
        out.slot = slotIt->second;

        // Follow same / same-phase to a place of its own; a spread keeps the slot it was written for
        // (its players are the ones spread).
        std::string phaseId = active->id, slot = out.slot;
        if (auto own = active->places.find(out.slot); own != active->places.end())
        {
            out.react = own->second.react;
            out.reactDistance = own->second.reactDistance;
        }
        Placement const* place = nullptr;
        for (int depth = 0; depth < 8; ++depth)
        {
            auto phaseIt = std::find_if(book->phases.begin(), book->phases.end(), [&](PlanPhase const& p) { return p.id == phaseId; });
            if (phaseIt == book->phases.end())
                return false;
            auto placeIt = phaseIt->places.find(slot);
            if (placeIt == phaseIt->places.end())
                return false;
            place = &placeIt->second;
            if (place->mode == "same")
                slot = place->as;
            else if (place->mode == "same-phase")
                phaseId = place->phase;
            else
                break;
        }
        if (!place)
            return false;
        out.mode = place->mode;
        Map* map = bot->GetMap();
        auto floorAt = [&](float x, float y, Position& spot) {
            float const z = map->GetHeight(boss->GetPhaseMask(), x, y, boss->GetPositionZ() + 5.0f);
            if (std::fabs(z - boss->GetPositionZ()) > 3.0f)
                return false;
            spot.Relocate(x, y, z);
            return true;
        };
        // A point relative to the boss, mirrored where that side is no floor.
        // A point relative to the boss, mirrored where that side is no floor, then nearer to him (by the
        // room's edge the stack's spot behind him can be off the floor on both sides: straight behind
        // mirrors onto itself); at worst his own middle, inside his model.
        auto fromBoss = [&](float distance, float angleDeg, Position& spot) {
            for (float scale : { 1.0f, 0.5f, 0.0f })
                for (float sign : { 1.0f, -1.0f })
                {
                    float const angle = Facing(boss) + sign * angleDeg * float(M_PI) / 180.0f;
                    if (floorAt(boss->GetPositionX() + std::cos(angle) * distance * scale, boss->GetPositionY() + std::sin(angle) * distance * scale, spot))
                        return true;
                }
            return false;
        };
        float const bossOff = boss->GetExactDist2d(book->middleX, book->middleY);
        // One walk, as a tank would (owner, 20 Nov 2026: the tank ran about far too often after the storm
        // only to stand him perfectly): it begins when he stands more than holdOff yards off the middle,
        // ends once the tank is on its spot and he has stopped, wherever that leaves him, or after 8 s
        // (a spot behind a wall), and none follows for 15 seconds.
        auto held = holdAt.find(bot->GetGUID());
        bool const canHold = place->holdBoss && boss->GetVictim() == bot && !boss->HasAura(SPELL_BONE_STORM);
        auto const began = holdBegan.find(bot->GetGUID());
        bool const tooLong = began != holdBegan.end() && session->tick > began->second + 8;
        if (held != holdAt.end() && (!canHold || tooLong || (bot->GetExactDist2d(&held->second) < 2.0f && !boss->isMoving())))
        {
            holdAt.erase(held);
            held = holdAt.end();
            holdEnded[bot->GetGUID()] = session->tick;
        }
        auto const ended = holdEnded.find(bot->GetGUID());
        if (held == holdAt.end() && canHold && bossOff > place->holdOff && (ended == holdEnded.end() || session->tick > ended->second + 15))
        {
            // He chases a target beyond his melee range and walks to the sum of the two hitboxes from
            // where it stands (ChaseMovementGenerator: maxTarget = CONTACT_DISTANCE + chaseRange; 20.25
            // yd is his combat reach), so the tank stands that far past the middle on the side away from
            // him, and he walks onto the middle. The spot is fixed as the walk begins (worked out again
            // from the moving boss it flips sides once he passes the middle).
            float const ux = (book->middleX - boss->GetPositionX()) / bossOff, uy = (book->middleY - boss->GetPositionY()) / bossOff;
            float const reach = boss->GetCombatReach() + bot->GetCombatReach();
            float const x = book->middleX + ux * reach, y = book->middleY + uy * reach;
            Position spot;
            if (!floorAt(x, y, spot))
                spot.Relocate(x, y, boss->GetPositionZ());
            held = holdAt.emplace(bot->GetGUID(), spot).first;
            holdBegan[bot->GetGUID()] = session->tick;
        }
        if (held != holdAt.end())
        {
            out.mode = "hold";
            out.leash = 1.5f;
            out.spot = held->second;
        }
        else if (place->mode == "fixed")
        {
            out.leash = 3.0f;
            if (!floorAt(place->x, place->y, out.spot))
                out.spot.Relocate(place->x, place->y, boss->GetPositionZ());
        }
        else if (place->mode == "pull")
        {
            // Just outside his aggro range (Creature::GetAggroRange, measured centre to centre:
            // Creature.cpp's IsWithinDistInMap without radii; 23 yd for him against level 80), on the
            // line from him to the gate. Taunted from there he walks to the sum of the hitboxes from the
            // tank (ChaseMovementGenerator cuts its path to it, 22.25 yd), about a yard towards it.
            // From his spot, not where he is: a boss still walking home from the last run moved it.
            float const range = boss->GetAggroRange(bot) + 0.5f;
            float const dx = book->entranceX - book->middleX, dy = book->entranceY - book->middleY;
            float const length = std::max(0.1f, std::sqrt(dx * dx + dy * dy));
            out.leash = 1.0f;
            float const x = book->middleX + dx / length * range, y = book->middleY + dy / length * range;
            if (!floorAt(x, y, out.spot))
                out.spot.Relocate(x, y, boss->GetPositionZ());
        }
        else if (place->mode == "boss")
        {
            out.leash = place->distance < 8.0f ? 2.0f : 3.0f;
            if (!fromBoss(place->distance, place->angle, out.spot))
                return false;
        }
        else if (place->mode == "spread")
        {
            Position middle;
            if (place->center == "boss")
            {
                if (!fromBoss(place->distance, place->angle, middle))
                    return false;
            }
            else
                middle.Relocate(place->x, place->y, boss->GetPositionZ());
            // The players of the slot that holds this spread, evenly round the circle, the first towards
            // the boss's facing.
            std::vector<ObjectGuid> const& members = assignment.members.at(out.slot);
            std::vector<ObjectGuid> spreaders = members;
            if (slot != out.slot)
                if (auto it = assignment.members.find(slot); it != assignment.members.end())
                    spreaders = it->second;
            size_t index = std::find(spreaders.begin(), spreaders.end(), bot->GetGUID()) - spreaders.begin();
            size_t const count = std::max<size_t>(1, spreaders.size());
            if (index >= count)
                index = 0;
            float const angle = Facing(boss) + float(index) * 2.0f * float(M_PI) / float(count);
            out.leash = 2.0f;
            if (!floorAt(middle.GetPositionX() + std::cos(angle) * place->radius, middle.GetPositionY() + std::sin(angle) * place->radius, out.spot))
                out.spot.Relocate(middle.GetPositionX() + std::cos(angle) * place->radius, middle.GetPositionY() + std::sin(angle) * place->radius, boss->GetPositionZ());
        }
        else
        {
            // stay: where it stood as the phase began.
            out.leash = 4.0f;
            auto& at = stayAt[bot->GetGUID()];
            if (at.first != out.phase)
                at = { out.phase, bot->GetPosition() };
            out.spot = at.second;
        }
        if (place->tolerance > 0.0f && out.mode != "hold")
            out.leash = place->tolerance;
        // Not into ground fire the plan does not know about: a hazard by the spot holds the bot where it
        // is, and the bot's own avoid aoe steps it out.
        if (!book->hazards.empty())
        {
            std::list<Creature*> fires;
            bot->GetCreatureListWithEntryInGrid(fires, std::vector<uint32>(book->hazards.begin(), book->hazards.end()), 40.0f);
            for (Creature* fire : fires)
                if (fire->IsAlive() && fire->GetExactDist2d(&out.spot) < 4.0f)
                    out.leash = std::max(out.leash, 10.0f);
        }
        return true;
    }

    // The trainee's editor hears who fills which slot: "slots Name=slot,Name=slot" (addon whisper).
    void TellSlots()
    {
        std::shared_ptr<Playbook const> book = std::atomic_load(&playbook);
        if (!book)
            return;
        for (auto const& [instance, session] : sessions)
        {
            Player* trainee = ObjectAccessor::FindPlayer(session.trainee);
            if (!trainee)
                continue;
            Assignment const assignment = Assign(*book, trainee);
            std::string text = "slots ";
            bool first = true;
            for (Player* member : RaidOf(trainee))
                if (auto it = assignment.slotOf.find(member->GetGUID()); it != assignment.slotOf.end())
                {
                    text += std::string(first ? "" : ",") + member->GetName() + "=" + it->second;
                    first = false;
                }
            Tell(trainee, text);
        }
    }

    // A Bone Storm charge on its way to a player whose plan says "disengage": once the boss is
    // `reactDistance` yards away the hunter turns to him and leaps back (Disengage, 781), so the
    // charge lands where he stood (the owner's heroic bait: the off tank need not leave early).
    void ReactToCharge(Creature* boss, ObjectGuid target)
    {
        Player* bot = ObjectAccessor::GetPlayer(*boss, target);
        if (!bot || !bot->IsAlive() || !IsBot(bot))
            return;
        Player* trainee = OwnerOf(bot);
        PlanSpot plan;
        if (!trainee || !PlanFor(bot, trainee, plan) || plan.react != "disengage")
            return;
        if (boss->GetExactDist2d(bot) > plan.reactDistance || !bot->HasSpell(781) || bot->HasSpellCooldown(781))
            return;
        // Disengage leaps back from the caster's own orientation (Unit::JumpTo, forward = false), so
        // the server-side orientation is turned first; the spline only shows the turn.
        // A shot being cast blocks it (SPELL_FAILED_SPELL_IN_PROGRESS): interrupted first.
        bot->InterruptNonMeleeSpells(false);
        bot->StopMoving();
        bot->SetOrientation(bot->GetAngle(boss));
        bot->SetFacingToObject(boss);
        SpellCastResult const result = bot->CastSpell(bot, 781, false);
        // Each outcome once per charge (a failed cast is tried again on his next update).
        static std::map<ObjectGuid, std::pair<uint32, SpellCastResult>> told;
        auto ai = dynamic_cast<TrainingMarrowgarAI*>(boss->AI());
        uint32 const charge = ai ? ai->StormChargesArrived() : 0;
        auto& last = told[bot->GetGUID()];
        if (last.first == charge + 1 && last.second == result)
            return;
        last = { charge + 1, result };
        LOG_INFO("module", "mgt-react {{\"who\":\"{}\",\"react\":\"disengage\",\"boss\":{:.1f},\"result\":{}}}", bot->GetName(), boss->GetExactDist2d(bot), uint32(result));
    }

    // ---- Starts ------------------------------------------------------------------------------
    // Owner, 20 Nov 2026: whatever the start, the first moment must look right. From the pull the raid
    // waits at the gate, a ten-second pull timer runs, the tank walks to just outside his aggro range
    // and taunts him at 0. From a later start (Bone Storm, spikes) everyone already stands where that
    // moment has them: the tanks on their spot in front of him, the stack in his back, and so on.

    // A slot's own placement in a phase through same / same-phase (as PlanFor follows them).
    Placement const* ResolvePlace(Playbook const& book, std::string phaseId, std::string slot)
    {
        for (int depth = 0; depth < 8; ++depth)
        {
            auto phase = std::find_if(book.phases.begin(), book.phases.end(), [&](PlanPhase const& p) { return p.id == phaseId; });
            if (phase == book.phases.end())
                return nullptr;
            auto place = phase->places.find(slot);
            if (place == phase->places.end())
                return nullptr;
            if (place->second.mode == "same")
                slot = place->second.as;
            else if (place->second.mode == "same-phase")
                phaseId = place->second.phase;
            else
                return &place->second;
        }
        return nullptr;
    }

    // His spot for a later start: the playbook's, facing the first tank slot's fixed spot in the
    // fallback phase (the one whose trigger is "normal"), as the tanks would have turned him.
    Position BossStartSpot(Creature* boss)
    {
        Position spot = boss->GetHomePosition();
        std::shared_ptr<Playbook const> book = std::atomic_load(&playbook);
        if (!book)
            return spot;
        float const z = boss->GetMap()->GetHeight(boss->GetPhaseMask(), book->middleX, book->middleY, spot.GetPositionZ() + 5.0f);
        spot.Relocate(book->middleX, book->middleY, std::fabs(z - spot.GetPositionZ()) < 5.0f ? z : spot.GetPositionZ());
        for (PlanPhase const& phase : book->phases)
        {
            if (phase.when != "normal")
                continue;
            for (SlotRule const& rule : book->slots)
                if (rule.role == "tank")
                    if (Placement const* place = ResolvePlace(*book, phase.id, rule.id); place && place->mode == "fixed")
                    {
                        spot.SetOrientation(Position::NormalizeOrientation(std::atan2(place->y - spot.GetPositionY(), place->x - spot.GetPositionX())));
                        return spot;
                    }
        }
        return spot;
    }

    // The pull's tank: the first member of the first tank slot (the playbook's order; the trainee when
    // he plays it), else any bot tank.
    Player* PullTank(Player* trainee)
    {
        if (std::shared_ptr<Playbook const> book = std::atomic_load(&playbook))
        {
            Assignment const assignment = Assign(*book, trainee);
            for (SlotRule const& rule : book->slots)
                if (rule.role == "tank")
                {
                    auto members = assignment.members.find(rule.id);
                    if (members != assignment.members.end() && !members->second.empty())
                        if (Player* tank = ObjectAccessor::FindPlayer(members->second.front()))
                            return tank;
                }
        }
        return BotTank(trainee);
    }

    // The class's taunt: Taunt, Hand of Reckoning, Dark Command, Growl.
    uint32 TauntOf(Player* tank)
    {
        switch (tank->getClass())
        {
            case CLASS_WARRIOR: return 355;
            case CLASS_PALADIN: return 62124;
            case CLASS_DEATH_KNIGHT: return 56222;
            case CLASS_DRUID: return 6795;
            default: return 0;
        }
    }

    // Everyone where the start has them. The pull: in rows of five at the gate (the playbook's
    // "entrance"), facing him. A later start: each on its planned spot of the phase that holds then
    // (him idle on his spot: the fallback phase; for a Bone Storm start the storm is seconds away, so
    // "storm-soon" holds through its countdown), facing him; a player without a plan stays.
    void PlaceForStart(Player* trainee, Creature* boss, bool pull)
    {
        std::shared_ptr<Playbook const> book = std::atomic_load(&playbook);
        std::vector<Player*> members;
        for (Player* member : RaidOf(trainee))
            if (member->IsAlive() && member->GetMap() == boss->GetMap() && !member->IsGameMaster())
                members.push_back(member);
        std::sort(members.begin(), members.end(), [](Player* a, Player* b) { return a->GetGUID() < b->GetGUID(); });
        Map* map = boss->GetMap();
        auto floorZ = [&](float x, float y) {
            float const z = map->GetHeight(boss->GetPhaseMask(), x, y, boss->GetPositionZ() + 5.0f);
            return std::fabs(z - boss->GetPositionZ()) < 5.0f ? z : boss->GetPositionZ();
        };
        if (pull)
        {
            float const gx = book ? book->entranceX : -331.0f, gy = book ? book->entranceY : 2211.1f;
            float const toBoss = std::atan2(boss->GetPositionY() - gy, boss->GetPositionX() - gx);
            for (size_t i = 0; i < members.size(); ++i)
            {
                float const across = (float(i % 5) - 2.0f) * 2.5f, back = float(i / 5) * 2.5f;
                float const x = gx - std::cos(toBoss) * back + std::cos(toBoss + float(M_PI) / 2.0f) * across;
                float const y = gy - std::sin(toBoss) * back + std::sin(toBoss + float(M_PI) / 2.0f) * across;
                members[i]->NearTeleportTo(x, y, floorZ(x, y), toBoss);
            }
            return;
        }
        for (Player* member : members)
        {
            PlanSpot plan;
            if (!PlanFor(member, trainee, plan))
                continue;
            float const x = plan.spot.GetPositionX(), y = plan.spot.GetPositionY();
            member->NearTeleportTo(x, y, floorZ(x, y), std::atan2(boss->GetPositionY() - y, boss->GetPositionX() - x));
        }
    }

    // The countdown's numbers in the client's raid warning frame (3.3.5a has no countdown frame of its
    // own; raids counted down in raid warnings): numbers only, so no text of either language. From the
    // trainee, as the raid's leader. Players only; the bots do not read it.
    void RaidWarning(Player* trainee, std::string const& text)
    {
        WorldPacket data;
        ChatHandler::BuildChatPacket(data, CHAT_MSG_RAID_WARNING, LANG_UNIVERSAL, trainee, nullptr, text);
        for (Player* member : RaidOf(trainee))
            if (!IsBot(member) && member->GetSession())
                member->GetSession()->SendPacket(&data);
    }

    // At 0: his run's AI (no longer idle), and the pull. From the pull the tank taunts him (the class's
    // taunt; when that fails, he is put on the tank); a trainee who tanks pulls him himself. A later
    // start puts him on the tank at once.
    void BeginRun(Player* trainee, Creature* boss, Run const& run, std::string const& startName)
    {
        Session& session = SessionFor(trainee);
        session.counting = false;
        session.tick = 0;
        session.awayTicks.clear();
        session.coldflameHits.clear();
        boss->AIM_Initialize(new TrainingMarrowgarAI(boss, run));
        boss->ClearUnitState(UNIT_STATE_EVADE);
        Player* tank = PullTank(trainee);
        Tell(trainee, "state " + startName + " " + (run.heroicRules ? "1" : "0"));
        if (tank == trainee && !trainee->IsGameMaster())
        {
            LOG_INFO("module", "mgt: pull is the trainee's ({})", startName);
            return;
        }
        Unit* target = tank ? static_cast<Unit*>(tank) : static_cast<Unit*>(trainee);
        if (run.start == Start::Pull && tank)
            if (uint32 const taunt = TauntOf(tank))
            {
                SpellCastResult const result = tank->CastSpell(boss, taunt, false);
                LOG_INFO("module", "mgt: pull, {} taunts ({}) at {:.1f} yd: {}", tank->GetName(), taunt, tank->GetExactDist2d(boss), uint32(result));
                if (result == SPELL_CAST_OK)
                    return;
            }
        boss->AddThreat(target, 1000.0f);
        boss->AI()->AttackStart(target);
        LOG_INFO("module", "mgt: pull on {} ({})", target->GetName(), startName);
    }

    void BeginWhenReady(ObjectGuid traineeGuid, ObjectGuid bossGuid, Run run, std::string startName, std::function<bool()> current,
                        uint32 tries, Milliseconds delay);

    void StartCountdown(Player* trainee, Creature* boss, Run const& run, std::string const& startName)
    {
        bool const pull = run.start == Start::Pull;
        // His place: his spot (the playbook's, the owner's), whatever the start: idle until 0, he can
        // be put there, and the pull then needs no drag (he only ever walks towards his tank). Facing
        // the gate for the pull, his tanks for a later start. Home first, so the evade of StopRun
        // walks him there.
        Position at = BossStartSpot(boss);
        if (pull)
            if (std::shared_ptr<Playbook const> book = std::atomic_load(&playbook))
                at.SetOrientation(Position::NormalizeOrientation(std::atan2(book->entranceY - at.GetPositionY(), book->entranceX - at.GetPositionX())));
        boss->SetHomePosition(at);
        StopRun(trainee, boss);
        boss->NearTeleportTo(at.GetPositionX(), at.GetPositionY(), at.GetPositionZ(), at.GetOrientation());

        Session& session = SessionFor(trainee);
        session.active = true;
        session.heroicRules = run.heroicRules;
        session.tick = 0;
        session.awayTicks.clear();
        session.coldflameHits.clear();
        // What the last run left per bot (a drag's spot, where a "stay" began).
        for (Player* member : RaidOf(trainee))
        {
            holdAt.erase(member->GetGUID());
            holdEnded.erase(member->GetGUID());
            holdBegan.erase(member->GetGUID());
            stayAt.erase(member->GetGUID());
        }
        session.counting = true;
        session.pullStart = pull;
        session.stormStart = run.start == Start::Storm;
        uint32 const runId = ++session.runId;
        EnableTrainingStrategy(trainee);
        // The playbook's main tank is the raid's (the main-tank mark): mod-playerbots takes the marked
        // one, else the first tank in raid order (PlayerbotAI::GetMainTankGuid), and its other tank
        // taunted him off the planned one from the off tank's bait spot.
        if (Player* tank = PullTank(trainee))
            if (Group* group = trainee->GetGroup(); group && group->IsMember(tank->GetGUID()))
            {
                std::vector<ObjectGuid> marked;
                for (Group::MemberSlot const& slot : group->GetMemberSlots())
                    if ((slot.flags & MEMBER_FLAG_MAINTANK) && slot.guid != tank->GetGUID())
                        marked.push_back(slot.guid);
                for (ObjectGuid const& guid : marked)
                    group->SetGroupMemberFlag(guid, false, MEMBER_FLAG_MAINTANK);
                group->SetGroupMemberFlag(tank->GetGUID(), true, MEMBER_FLAG_MAINTANK);
            }
        PlaceForStart(trainee, boss, pull);
        LOG_INFO("module", "mgt-run {{\"start\":\"{}\",\"hc\":{}}}", startName, run.heroicRules ? 1 : 0);
        Tell(trainee, "ready " + startName);

        uint32 const seconds = pull ? 10 : 3;
        ObjectGuid const traineeGuid = trainee->GetGUID(), bossGuid = boss->GetGUID();
        uint32 const instance = trainee->GetMap()->GetInstanceId();
        auto current = [instance, runId]() {
            auto found = sessions.find(instance);
            return found != sessions.end() && found->second.active && found->second.runId == runId;
        };
        // The numbers, each second on the world thread.
        for (uint32 left = seconds; left > 0; --left)
            Later(Milliseconds((seconds - left) * 1000), [traineeGuid, left, current]() {
                if (Player* player = ObjectAccessor::FindPlayer(traineeGuid); player && current())
                    RaidWarning(player, std::to_string(left));
            });
        // The fight at 0, on the boss's own thread.
        BeginWhenReady(traineeGuid, bossGuid, run, startName, current, 0, Milliseconds(seconds * 1000));
    }

    // At 0, or for a pull once the bot tank stands on its pull spot (it walks from the gate and may be
    // a step short): looked at each quarter second, for up to 3 s; the raid waits at the gate till then.
    void BeginWhenReady(ObjectGuid traineeGuid, ObjectGuid bossGuid, Run run, std::string startName, std::function<bool()> current,
                        uint32 tries, Milliseconds delay)
    {
        Player* player = ObjectAccessor::FindPlayer(traineeGuid);
        Creature* boss = player ? ObjectAccessor::GetCreature(*player, bossGuid) : nullptr;
        if (!boss)
            return;
        boss->m_Events.AddEventAtOffset([traineeGuid, bossGuid, run, startName, current, tries]() {
            Player* player = ObjectAccessor::FindPlayer(traineeGuid);
            Creature* marrowgar = player ? ObjectAccessor::GetCreature(*player, bossGuid) : nullptr;
            if (!player || !marrowgar || !marrowgar->IsAlive() || !current())
                return;
            if (run.start == Start::Pull && tries < 12)
                if (Player* tank = PullTank(player); tank && tank != player && IsBot(tank))
                {
                    PlanSpot plan;
                    if (PlanFor(tank, player, plan) && tank->GetExactDist2d(&plan.spot) > 2.0f)
                    {
                        BeginWhenReady(traineeGuid, bossGuid, run, startName, current, tries + 1, 250ms);
                        return;
                    }
                }
            if (tries)
                LOG_INFO("module", "mgt: pull waited {} ms for the tank", tries * 250);
            BeginRun(player, marrowgar, run, startName);
        }, delay);
    }

    // mod-playerbots' hooks (src/Ai/Training/WotlkTraining.h).
    void InstallBotHooks()
    {
        WotlkTraining::owns = [](Player* bot) { return OwnerOf(bot) != nullptr; };
        WotlkTraining::place = [](Player* bot, Position& spot, float& leash) {
            Player* trainee = OwnerOf(bot);
            PlanSpot plan;
            if (!trainee || !PlanFor(bot, trainee, plan))
                return false;
            spot = plan.spot;
            leash = plan.leash;
            return true;
        };
        WotlkTraining::allows = [](Player* /*bot*/, std::string const& action) {
            std::shared_ptr<Playbook const> book = std::atomic_load(&playbook);
            return book && book->allow.count(action) != 0;
        };
    }

    // The bots take the training's places (mod-playerbots' "wotlk training" strategy), in and out of combat.
    void EnableTrainingStrategy(Player* master)
    {
        for (Player* member : RaidOf(master))
            if (member != master && IsBot(member))
                if (PlayerbotAI* ai = sPlayerbotsMgr.GetPlayerbotAI(member))
                {
                    ai->ChangeStrategy("+wotlk training", BOT_STATE_COMBAT);
                    ai->ChangeStrategy("+wotlk training", BOT_STATE_NON_COMBAT);
                }
        TellSlots();
    }

    // ---- The run log -------------------------------------------------------------------------
    //
    // Owner, 20 Nov 2026: "put actually good logging into all this and check all this stuff
    // constantly". Each second of a run one line `mgt-tick {json}` in the server log: the phase, the
    // boss (place, facing, health, his target, how far from the circle's middle) and every raid
    // member (role and plan mode in this phase, place, distance and angle to the boss, distance to
    // its planned spot, moving, health, impaled, dead, Coldflame hits since the last tick, and a bot's
    // last action with its age in ms). Lines `mgt-anomaly {json}`: a bot off its planned spot for
    // 2 s or more once the boss stands (10 s after the pull and after Bone Storm), the boss off the
    // playbook's spot for him ("middle"), Coldflame on a stack member outside the storm, a death.
    // tools/training-monitor.ts reads them.

    uint32 monitorClock = 0;
    // His spot from the playbook (the owner places it in the editor), else his spawn.
    Position BossSpot()
    {
        if (std::shared_ptr<Playbook const> book = std::atomic_load(&playbook))
            return { book->middleX, book->middleY, 42.0f };
        return { -401.4f, 2211.1f, 42.0f };
    }

    std::string Fixed(float value)
    {
        char text[32];
        std::snprintf(text, sizeof(text), "%.1f", value);
        return text;
    }

    std::string Quoted(std::string const& text)
    {
        return "\"" + text + "\"";
    }

    void Anomaly(Session& session, std::string const& kind, std::string const& who, std::string const& detail)
    {
        LOG_INFO("module", "mgt-anomaly {}", "{\"t\":" + std::to_string(session.tick) + ",\"kind\":" + Quoted(kind) + ",\"who\":" + Quoted(who) + "," + detail + "}");
    }

    void MonitorRun(Session& session)
    {
        Player* trainee = ObjectAccessor::FindPlayer(session.trainee);
        if (!trainee || trainee->GetMapId() != MAP_ICECROWN_CITADEL)
            return;
        Creature* boss = FindBoss(trainee->GetMap());
        if (!boss)
            return;
        Position const spot = BossSpot();
        ++session.tick;
        bool const storm = boss->HasAura(SPELL_BONE_STORM);
        bool const engaged = boss->IsInCombat();
        if (storm)
            session.lastStormTick = session.tick;
        bool const settled = engaged && session.tick > 10 && (session.lastStormTick == 0 || session.tick > session.lastStormTick + 10) && !boss->isMoving();
        std::string phase = PhaseOf(boss);
        if (std::shared_ptr<Playbook const> book = std::atomic_load(&playbook))
            if (PlanPhase const* active = ActivePhase(*book, session, boss))
                phase = active->id;
        Unit* victim = boss->GetVictim();
        std::string line = "{\"t\":" + std::to_string(session.tick) + ",\"phase\":" + Quoted(phase) + ",\"boss\":{\"x\":" + Fixed(boss->GetPositionX()) +
            ",\"y\":" + Fixed(boss->GetPositionY()) + ",\"o\":" + Fixed(boss->GetOrientation()) + ",\"hp\":" + Fixed(boss->GetHealthPct()) +
            ",\"storm\":" + (storm ? "1" : "0") + ",\"combat\":" + (engaged ? "1" : "0") + ",\"victim\":" + Quoted(victim ? victim->GetName() : "") +
            ",\"middleOff\":" + Fixed(boss->GetExactDist2d(&spot)) + "},\"raid\":[";
        bool first = true;
        for (Player* member : RaidOf(trainee))
        {
            if (member->GetMap() != trainee->GetMap() || member->IsGameMaster())
                continue;
            PlayerbotAI* ai = sPlayerbotsMgr.GetPlayerbotAI(member);
            PlanSpot plan;
            bool const planned = ai && PlanFor(member, trainee, plan);
            std::string const role = planned ? plan.role : BaseRole(member);
            float const toBoss = member->GetExactDist2d(boss);
            float const angle = Position::NormalizeOrientation(boss->GetAngle(member) - Facing(boss)) * 180.0f / float(M_PI);
            float const off = planned ? member->GetExactDist2d(&plan.spot) : -1.0f;
            bool const impaled = member->HasAura(SPELL_IMPALED) || member->GetVehicle();
            uint32 const flames = session.coldflameHits[member->GetGUID()];
            std::string action;
            uint32 actionAge = 0;
            if (ai)
                if (Engine* engine = ai->GetCurrentEngine())
                {
                    action = engine->lastExecuted;
                    actionAge = getMSTimeDiff(engine->lastExecutedMs, getMSTime());
                }
            line += std::string(first ? "" : ",") + "{\"n\":" + Quoted(member->GetName()) + ",\"r\":" + Quoted(role) + ",\"slot\":" + Quoted(planned ? plan.slot : "") +
                ",\"mode\":" + Quoted(planned ? plan.mode : "") +
                ",\"x\":" + Fixed(member->GetPositionX()) + ",\"y\":" + Fixed(member->GetPositionY()) + ",\"boss\":" + Fixed(toBoss) + ",\"ang\":" + Fixed(angle) +
                ",\"off\":" + Fixed(off) + ",\"mv\":" + (member->isMoving() ? "1" : "0") + ",\"hp\":" + Fixed(member->GetHealthPct()) +
                ",\"imp\":" + (impaled ? "1" : "0") + ",\"dead\":" + (member->IsAlive() ? "0" : "1") + ",\"cf\":" + std::to_string(flames) +
                ",\"act\":" + Quoted(action) + ",\"actAge\":" + std::to_string(actionAge) + "}";
            first = false;

            std::string const who = member->GetName();
            bool const inStack = role == "melee" || role == "ranged" || role == "healer";
            if (!member->IsAlive())
                Anomaly(session, "dead", who, "\"role\":" + Quoted(role));
            else if (settled && planned && !impaled && off > plan.leash + 4.0f)
            {
                if (++session.awayTicks[member->GetGUID()] >= 2)
                    Anomaly(session, "off-plan", who, "\"role\":" + Quoted(role) + ",\"slot\":" + Quoted(plan.slot) + ",\"phase\":" + Quoted(phase) + ",\"mode\":" + Quoted(plan.mode) +
                        ",\"off\":" + Fixed(off) + ",\"boss\":" + Fixed(toBoss) + ",\"ang\":" + Fixed(angle) + ",\"mv\":" + (member->isMoving() ? "1" : "0") +
                        ",\"act\":" + Quoted(action) + ",\"actAge\":" + std::to_string(actionAge));
            }
            else
                session.awayTicks[member->GetGUID()] = 0;
            if (settled && inStack && flames > 0)
                Anomaly(session, "coldflame-in-stack", who, "\"hits\":" + std::to_string(flames) + ",\"off\":" + Fixed(off) + ",\"boss\":" + Fixed(toBoss));
        }
        line += "]}";
        LOG_INFO("module", "mgt-tick {}", line);
        if (session.tick % 5 == 0)
            TellSlots();
        if (settled && boss->GetExactDist2d(&spot) > 12.0f)
            Anomaly(session, "boss-off-middle", "boss", "\"off\":" + Fixed(boss->GetExactDist2d(&spot)) + ",\"victim\":" + Quoted(victim ? victim->GetName() : ""));
        session.coldflameHits.clear();
    }

    class mgt_worldscript : public WorldScript
    {
    public:
        mgt_worldscript() : WorldScript("mgt_worldscript", { WORLDHOOK_ON_UPDATE }) { }

        void OnUpdate(uint32 diff) override
        {
            worldClock += diff;
            monitorClock += diff;
            if (monitorClock >= 1000)
            {
                monitorClock = 0;
                LoadPlaybook();
                for (auto& [instanceId, session] : sessions)
                    if (session.active)
                        MonitorRun(session);
            }
            if (deferred.empty())
                return;
            std::vector<Deferred> due;
            for (auto it = deferred.begin(); it != deferred.end();)
            {
                if (it->due <= worldClock)
                {
                    due.push_back(std::move(*it));
                    it = deferred.erase(it);
                }
                else
                    ++it;
            }
            for (Deferred& item : due)
                item.work();
        }
    };
}

void AddSC_marrowgar_training()
{
    InstallBotHooks();
    new mgt_worldscript();
    new mgt_allcreaturescript();
    new mgt_commandscript();
    new mgt_playerscript();
    new mgt_unitscript();
}

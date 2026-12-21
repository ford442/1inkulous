// ABI shims for the shaman and spells.

#include "1inkulous/core_abi.h"

#include "1inkulous/core.hpp"
#include "core_abi_internal.hpp"

#include <vector>

namespace {

using inkulous::abi::simulation;
using inkulous::abi::route_points;
using inkulous::abi::write_route;


const inkulous::SpellRules* rules_of(int spell) {
  return inkulous::valid_spell(spell) ? &inkulous::kSpellRules[spell] : nullptr;
}

inkulous::SpellTarget spell_target(double x, double y, double z, double ox, double oy, double oz) {
  inkulous::SpellTarget target;
  target.at[0] = x;
  target.at[1] = y;
  target.at[2] = z;
  target.from[0] = ox;
  target.from[1] = oy;
  target.from[2] = oz;
  return target;
}

}  // namespace

extern "C" {

// --- shaman and spells ---------------------------------------------------

INKULOUS_EXPORT int core_shaman_spawn(double x, double y, double z, int tribe) {
  return simulation().shamans().spawn(x, y, z, tribe);
}

INKULOUS_EXPORT int core_shaman(int tribe) {
  if (tribe < 0 || tribe >= inkulous::kMaxTribes) {
    return -1;
  }
  return simulation().followers().shaman(tribe);
}

INKULOUS_EXPORT double core_mana(int tribe) { return simulation().shamans().mana(tribe); }

INKULOUS_EXPORT double core_mana_income(int tribe) { return simulation().shamans().income(tribe); }

INKULOUS_EXPORT double core_mana_max(void) { return inkulous::kMaxMana; }

INKULOUS_EXPORT void core_mana_set(int tribe, double mana) {
  simulation().shamans().set_mana(tribe, mana);
}

INKULOUS_EXPORT int core_spell_count(void) { return inkulous::kSpellCount; }

INKULOUS_EXPORT double core_spell_cost(int spell) {
  return rules_of(spell) ? rules_of(spell)->cost : 0.0;
}

INKULOUS_EXPORT double core_spell_range(int spell) {
  return rules_of(spell) ? rules_of(spell)->range : 0.0;
}

INKULOUS_EXPORT double core_spell_cast_seconds(int spell) {
  return rules_of(spell) ? rules_of(spell)->cast_seconds : 0.0;
}

INKULOUS_EXPORT double core_spell_cooldown_seconds(int spell) {
  return rules_of(spell) ? rules_of(spell)->cooldown_seconds : 0.0;
}

INKULOUS_EXPORT double core_spell_radius(int spell) {
  return rules_of(spell) ? simulation().shamans().spell_angle(static_cast<inkulous::Spell>(spell))
                         : 0.0;
}

INKULOUS_EXPORT int core_spell_check(
    int spell, int tribe, double x, double y, double z, double ox, double oy, double oz) {
  return static_cast<int>(simulation().shamans().check(static_cast<inkulous::Spell>(spell), tribe,
                                                       spell_target(x, y, z, ox, oy, oz)));
}

INKULOUS_EXPORT int core_spell_cast(
    int spell, int tribe, double x, double y, double z, double ox, double oy, double oz) {
  return static_cast<int>(simulation().shamans().cast(static_cast<inkulous::Spell>(spell), tribe,
                                                      spell_target(x, y, z, ox, oy, oz)));
}

INKULOUS_EXPORT void core_spell_cancel(int tribe) { simulation().shamans().cancel(tribe); }

INKULOUS_EXPORT void core_spell_set_unlock(int tribe, int spell, int at) {
  if (inkulous::valid_spell(spell)) {
    simulation().shamans().set_unlock(tribe, static_cast<inkulous::Spell>(spell), at);
  }
}

INKULOUS_EXPORT int core_spell_unlock_at(int tribe, int spell) {
  if (!inkulous::valid_spell(spell)) {
    return inkulous::kSpellNever;
  }
  return simulation().shamans().unlock_at(tribe, static_cast<inkulous::Spell>(spell));
}

INKULOUS_EXPORT int core_spell_casting(int tribe) { return simulation().shamans().casting(tribe); }

INKULOUS_EXPORT double core_spell_progress(int tribe) {
  return simulation().shamans().cast_progress(tribe);
}

INKULOUS_EXPORT float* core_spell_target(int tribe) {
  static float target[4];
  double at[3];
  double angle = 0.0;
  if (simulation().shamans().cast_disc(tribe, at, angle)) {
    target[0] = static_cast<float>(at[0]);
    target[1] = static_cast<float>(at[1]);
    target[2] = static_cast<float>(at[2]);
    target[3] = static_cast<float>(angle);
  } else {
    target[0] = target[1] = target[2] = target[3] = 0.0f;
  }
  return target;
}

INKULOUS_EXPORT double core_spell_cooldown(int tribe, int spell) {
  return inkulous::valid_spell(spell)
             ? simulation().shamans().cooldown(tribe, static_cast<inkulous::Spell>(spell))
             : 0.0;
}

INKULOUS_EXPORT int core_spell_ended(int tribe) {
  return static_cast<int>(simulation().shamans().last_end(tribe).count);
}

INKULOUS_EXPORT int core_spell_ended_spell(int tribe) {
  return static_cast<int>(simulation().shamans().last_end(tribe).spell);
}

INKULOUS_EXPORT int core_spell_ended_result(int tribe) {
  return static_cast<int>(simulation().shamans().last_end(tribe).result);
}

INKULOUS_EXPORT int core_land_bridge_stamp_count(void) {
  return simulation().shamans().stamp_count();
}

INKULOUS_EXPORT float* core_land_bridge_stamps(void) {
  return const_cast<float*>(simulation().shamans().stamps());
}

INKULOUS_EXPORT double core_land_bridge_height(void) { return inkulous::kLandBridgeHeight; }

INKULOUS_EXPORT int core_population(int tribe) { return simulation().shamans().population(tribe); }

INKULOUS_EXPORT int core_tree_plant(double x, double y, double z, double size, double turn) {
  return simulation().trees().plant(x, y, z, size, turn);
}

INKULOUS_EXPORT double core_tree_size(int id) { return simulation().trees().size(id); }

INKULOUS_EXPORT double core_tree_turn(int id) { return simulation().trees().turn(id); }

INKULOUS_EXPORT int core_shaman_fallen(int tribe) {
  return simulation().followers().fallen(tribe) ? 1 : 0;
}

INKULOUS_EXPORT void core_shaman_set_reincarnation_steps(int steps) {
  simulation().shamans().set_reincarnation_steps(steps);
}

INKULOUS_EXPORT int core_shaman_return_steps(int tribe) {
  return simulation().shamans().return_steps(tribe);
}

INKULOUS_EXPORT int core_match_over(void) { return simulation().shamans().match_over() ? 1 : 0; }

INKULOUS_EXPORT int core_match_winner(void) { return simulation().shamans().winner(); }

INKULOUS_EXPORT int core_ai_enable(int tribe) { return simulation().ai().enable(tribe) ? 1 : 0; }

INKULOUS_EXPORT void core_ai_disable(int tribe) { simulation().ai().disable(tribe); }

INKULOUS_EXPORT int core_ai_enabled(int tribe) { return simulation().ai().enabled(tribe) ? 1 : 0; }

INKULOUS_EXPORT int core_ai_last_action(int tribe) {
  return static_cast<int>(simulation().ai().last_action(tribe));
}

INKULOUS_EXPORT int core_ai_actions(int tribe) { return simulation().ai().actions(tribe); }

INKULOUS_EXPORT int core_ai_thinks(int tribe) { return simulation().ai().thinks(tribe); }

INKULOUS_EXPORT double core_ai_think_seconds(void) { return inkulous::kAiThinkSeconds; }

INKULOUS_EXPORT int core_ai_configure(int tribe,
                                      double think_seconds,
                                      int hut_cap,
                                      double build_reach,
                                      double forage_reach,
                                      int patch,
                                      int muster,
                                      int settle,
                                      int bridges,
                                      int preachers,
                                      int firewarriors,
                                      int towers,
                                      int escort,
                                      int defend,
                                      int ferry) {
  inkulous::AiPersonality personality;
  personality.think_seconds = think_seconds;
  personality.hut_cap = hut_cap;
  personality.build_reach = build_reach;
  personality.forage_reach = forage_reach;
  personality.patch = patch;
  personality.muster = muster;
  personality.settle = settle;
  personality.bridges = bridges != 0;
  personality.preachers = preachers;
  personality.firewarriors = firewarriors;
  personality.towers = towers;
  personality.escort = escort;
  personality.defend = defend != 0;
  personality.ferry = ferry != 0;
  return simulation().ai().configure(tribe, personality) ? 1 : 0;
}

INKULOUS_EXPORT double core_ai_personality(int tribe, int field) {
  if (!inkulous::valid_tribe(tribe)) {
    return 0.0;
  }
  const inkulous::AiPersonality& p = simulation().ai().personality(tribe);
  switch (field) {
    case 0:
      return p.think_seconds;
    case 1:
      return p.hut_cap;
    case 2:
      return p.build_reach;
    case 3:
      return p.forage_reach;
    case 4:
      return p.patch;
    case 5:
      return p.muster;
    case 6:
      return p.settle;
    case 7:
      return p.bridges ? 1.0 : 0.0;
    case 8:
      return p.preachers;
    case 9:
      return p.firewarriors;
    case 10:
      return p.towers;
    case 11:
      return p.escort;
    case 12:
      return p.defend ? 1.0 : 0.0;
    case 13:
      return p.ferry ? 1.0 : 0.0;
    default:
      return 0.0;
  }
}

}  // extern "C"

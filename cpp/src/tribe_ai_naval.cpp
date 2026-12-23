#include "1inkulous/tribe_ai.hpp"

#include <algorithm>
#include <cmath>

#include "tribe_ai_internal.hpp"

namespace inkulous {

using detail::angle_between;
using detail::dot3;
using detail::node_dir;
using detail::normalize3;

bool TribeAi::try_bridge(std::int32_t tribe) {
  if (!personality(tribe).bridges || !shamans_->unlocked(tribe, Spell::kLandBridge)) {
    return false;
  }
  // Only for warriors that cannot get there: the first one stands for the
  // group, since they are sent together.
  std::int32_t warrior = -1;
  for (std::int32_t f = 0; f < followers_->count() && warrior < 0; ++f) {
    if (followers_->tribe(f) == tribe && followers_->is_fighter(f)) {
      warrior = f;
    }
  }
  if (warrior < 0) {
    return false;
  }
  const double* warrior_at = followers_->direction(warrior);
  double enemy[3];
  const bool known = known_enemy(tribe, warrior_at, enemy);
  // Not able to pay, she does not go: no walk to the shore, no bridge.
  const SpellRules& rules = spell_rules(Spell::kLandBridge);
  if (shamans_->mana(tribe) < rules.cost || shamans_->cooldown(tribe, Spell::kLandBridge) > 0.0) {
    return false;
  }

  const double* w = warrior_at;
  flood(grid_->nearest_walkable_node(w[0], w[1], w[2]));
  std::int32_t enemy_node = -1;
  if (known) {
    enemy_node = grid_->nearest_walkable_node(enemy[0], enemy[1], enemy[2]);
    if (reached(enemy_node)) {
      return false;  // A way round on foot: no gap to bridge.
    }
  } else {
    // Knowing of no enemy, the mana goes on a way off this ground only once
    // feet have nothing left to find on it.
    double unexplored[3];
    if (vision_ == nullptr || frontier(tribe, warrior_at, true, false, unexplored) ||
        !frontier(tribe, warrior_at, false, false, unexplored)) {
      return false;
    }
  }

  // The warriors' shore: their landmass's nodes with water next door.
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  std::vector<std::int32_t>& shore = ids_;
  shore.clear();
  for (const std::int32_t node : queue_) {
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      if (!grid_->dry(neighbors[link])) {
        shore.push_back(node);
        break;
      }
    }
  }
  std::sort(shore.begin(), shore.end());

  // The narrowest crossing from that shore onto the enemy's landmass — or,
  // knowing of no enemy, onto any other land — within the spell's reach: the
  // strait, wherever it is, not just the line straight at them.
  if (known) {
    flood(enemy_node);
  } else {
    queue_.clear();
    for (std::int32_t node = 0; node < grid_->node_count(); ++node) {
      if (grid_->walkable(node) && !reached(node)) {
        queue_.push_back(node);
      }
    }
  }
  const double reach = rules.range / grid_->planet_radius();
  const double cos_reach = std::cos(reach);
  std::int32_t near = -1;
  std::int32_t far = -1;
  double narrowest = -2.0;  // the best crossing's cosine: higher is narrower
  for (const std::int32_t from_node : shore) {
    const float* a = grid_->direction(from_node);
    for (const std::int32_t to_node : queue_) {
      const float* b = grid_->direction(to_node);
      const double cosine = (static_cast<double>(a[0]) * b[0] + static_cast<double>(a[1]) * b[1] +
                             static_cast<double>(a[2]) * b[2]);
      if (cosine >= cos_reach && cosine > narrowest) {
        narrowest = cosine;
        near = from_node;
        far = to_node;
      }
    }
  }
  if (near < 0) {
    return false;  // An ocean, not a strait.
  }
  double from[3];
  node_dir(*grid_, near, from);
  double at[3];
  node_dir(*grid_, far, at);

  SpellTarget target;
  for (int k = 0; k < 3; ++k) {
    target.at[k] = at[k];
    target.from[k] = from[k];
  }
  const SpellResult result = shamans_->check(Spell::kLandBridge, tribe, target);
  if (result == SpellResult::kOk) {
    return shamans_->cast(Spell::kLandBridge, tribe, target) == SpellResult::kOk;
  }
  if (result != SpellResult::kOutOfRange && result != SpellResult::kFogged) {
    return false;
  }
  // Too far from the strait, or the far shore out of sight: she walks to the
  // near end and casts on a later think, once she is idle there. Already
  // there and still unable to see across, there is nothing more to do.
  const std::int32_t shaman = followers_->shaman(tribe);
  if (result == SpellResult::kFogged &&
      angle_between(followers_->direction(shaman), from) <= grid_->min_link_angle()) {
    return false;
  }
  ids_.assign(1, shaman);
  return followers_->order_move(ids_, from[0], from[1], from[2]) > 0;
}

bool TribeAi::try_patch_spell(std::int32_t tribe) {
  const std::int32_t shaman = followers_->shaman(tribe);
  const double* at = followers_->direction(shaman);
  const double radius = grid_->planet_radius();

  const std::int32_t patch = personality(tribe).patch;
  if (patch <= 0) {
    return false;
  }
  for (const Spell spell : {Spell::kSwamp, Spell::kBlast}) {
    const SpellRules& rules = spell_rules(spell);
    if (!shamans_->unlocked(tribe, spell) || shamans_->mana(tribe) < rules.cost ||
        shamans_->cooldown(tribe, spell) > 0.0) {
      continue;
    }
    const double reach = rules.range / radius;
    const double disc = shamans_->spell_angle(spell);
    const double hut_margin = kHutRadius / radius;

    // Centred on each enemy in range in turn; the one catching the most,
    // with nobody of her own on it and none of her huts under it.
    std::int32_t best = -1;
    std::int32_t best_count = 0;
    for (std::int32_t f = 0; f < followers_->count(); ++f) {
      const std::int32_t other = followers_->tribe(f);
      if (other == tribe || !valid_tribe(other) || !sees(tribe, f)) {
        continue;
      }
      const double* centre = followers_->direction(f);
      if (angle_between(at, centre) > reach) {
        continue;
      }
      std::int32_t caught = 0;
      bool own = false;
      for (std::int32_t g = 0; g < followers_->count() && !own; ++g) {
        if (angle_between(centre, followers_->direction(g)) >= disc) {
          continue;
        }
        if (followers_->tribe(g) == tribe) {
          own = true;
        } else if (sees(tribe, g)) {
          ++caught;
        }
      }
      for (std::int32_t h = 0; h < huts_->count() && !own; ++h) {
        own = huts_->tribe(h) == tribe &&
              angle_between(centre, huts_->direction(h)) < disc + hut_margin;
      }
      if (!own && caught > best_count) {
        best = f;
        best_count = caught;
      }
    }
    if (best < 0 || best_count < patch) {
      continue;
    }
    SpellTarget target;
    const double* centre = followers_->direction(best);
    target.at[0] = centre[0];
    target.at[1] = centre[1];
    target.at[2] = centre[2];
    if (shamans_->cast(spell, tribe, target) == SpellResult::kOk) {
      return true;
    }
  }
  return false;
}

std::int32_t TribeAi::fleet(std::int32_t tribe) const {
  std::int32_t total = 0;
  for (std::int32_t b = 0; b < boats_->count(); ++b) {
    if (boats_->tribe(b) == tribe &&
        boats_->state(b) != static_cast<std::int32_t>(BoatState::kBeached)) {
      ++total;
    }
  }
  return total;
}

void TribeAi::plan_crossing(std::int32_t tribe, const Mind& mind) {
  const std::int32_t home_node =
      grid_->nearest_walkable_node(mind.home[0], mind.home[1], mind.home[2]);
  if (home_node < 0) {
    return;
  }
  flood(home_node);
  double e[3];
  // Knowing of no enemy, it sails to look where feet cannot.
  if (!known_enemy(tribe, mind.home, e) && !frontier(tribe, mind.home, false, false, e)) {
    return;
  }
  const std::int32_t enemy_node = grid_->nearest_walkable_node(e[0], e[1], e[2]);
  if (enemy_node < 0 || reached(enemy_node)) {
    return;  // A way on foot: nothing to cross.
  }

  // The tribe's own land, kept while the enemy's is flooded.
  const auto nodes = static_cast<std::size_t>(grid_->node_count());
  if (home_stamp_.size() != nodes) {
    home_stamp_.assign(nodes, 0);
    home_generation_ = 0;
  }
  if (++home_generation_ == 0) {
    std::fill(home_stamp_.begin(), home_stamp_.end(), 0);
    home_generation_ = 1;
  }
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  std::vector<std::int32_t>& coast = more_;
  coast.clear();
  for (const std::int32_t node : queue_) {
    home_stamp_[static_cast<std::size_t>(node)] = home_generation_;
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      if (grid_->wet(neighbors[link])) {
        coast.push_back(node);
        break;
      }
    }
  }

  // A strait a bridge spans is the bridge's to cross, for a tribe that
  // bridges at all.
  flood(enemy_node);
  if (personality(tribe).bridges && shamans_->unlock_at(tribe, Spell::kLandBridge) != kSpellNever) {
    const double cos_reach =
        std::cos(spell_rules(Spell::kLandBridge).range / grid_->planet_radius());
    for (const std::int32_t from : coast) {
      const float* a = grid_->direction(from);
      for (const std::int32_t to : queue_) {
        const float* b = grid_->direction(to);
        const double cosine = static_cast<double>(a[0]) * b[0] + static_cast<double>(a[1]) * b[1] +
                              static_cast<double>(a[2]) * b[2];
        if (cosine >= cos_reach) {
          return;
        }
      }
    }
  }

  // The sea that washes the tribe's coast, flooded out along the sea layer.
  if (sea_stamp_.size() != nodes) {
    sea_stamp_.assign(nodes, 0);
    sea_generation_ = 0;
  }
  if (++sea_generation_ == 0) {
    std::fill(sea_stamp_.begin(), sea_stamp_.end(), 0);
    sea_generation_ = 1;
  }
  const auto afloat = [&](std::int32_t node) {
    return sea_stamp_[static_cast<std::size_t>(node)] == sea_generation_;
  };
  std::vector<std::int32_t>& sea = ids_;
  sea.clear();
  for (const std::int32_t node : coast) {
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      const std::int32_t next = neighbors[link];
      if (!afloat(next) && grid_->sailable(next)) {
        sea_stamp_[static_cast<std::size_t>(next)] = sea_generation_;
        sea.push_back(next);
      }
    }
  }
  for (std::size_t head = 0; head < sea.size(); ++head) {
    const std::int32_t node = sea[head];
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      const std::int32_t next = neighbors[link];
      if (!afloat(next) && grid_->sea_steppable(node, link)) {
        sea_stamp_[static_cast<std::size_t>(next)] = sea_generation_;
        sea.push_back(next);
      }
    }
  }
  const auto on_sea = [&](std::int32_t node) {
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      if (afloat(neighbors[link])) {
        return true;
      }
    }
    return false;
  };

  // Land as near the enemy shaman as the sea reaches; and the tribe's own
  // dock nearest home, for the empty boat to come back to.
  Crossing plan;
  double best = 0.0;
  for (const std::int32_t node : queue_) {
    if (!grid_->dockside(node) || !on_sea(node)) {
      continue;
    }
    double at[3];
    node_dir(*grid_, node, at);
    const double angle = angle_between(at, e);
    if (plan.landing < 0 || angle < best) {
      plan.landing = node;
      best = angle;
    }
  }
  double nearest_home = 0.0;
  for (const std::int32_t node : coast) {
    if (!grid_->dockside(node) || !on_sea(node)) {
      continue;
    }
    double at[3];
    node_dir(*grid_, node, at);
    const double angle = angle_between(at, mind.home);
    if (plan.home_dock < 0 || angle < nearest_home) {
      plan.home_dock = node;
      nearest_home = angle;
    }
  }
  plan.wanted = plan.landing >= 0 && plan.home_dock >= 0;
  crossing_ = plan;
}

std::int32_t TribeAi::boatwright(std::int32_t tribe) const {
  if (!crossing_.wanted || fleet(tribe) > 0 || stores_->wood(tribe) < kBoatWoodCost) {
    return -1;
  }
  return open_hut(tribe, HutKind::kBoatYard);
}

bool TribeAi::try_launch(std::int32_t tribe) {
  const std::int32_t yard = boatwright(tribe);
  if (yard < 0) {
    return false;
  }
  idle_braves(tribe, ids_);
  return !ids_.empty() && huts_->order_enter(ids_, yard) > 0;
}

AiAction TribeAi::try_ferry(std::int32_t tribe, const Mind& mind) {
  if (!crossing_.wanted) {
    return AiAction::kWait;
  }
  // A muster at a time, as far as a boat holds.
  const std::int32_t party = std::min(personality(tribe).muster, kBoatCapacity);
  double landing[3];
  node_dir(*grid_, crossing_.landing, landing);
  double home_dock[3];
  node_dir(*grid_, crossing_.home_dock, home_dock);

  for (std::int32_t b = 0; b < boats_->count(); ++b) {
    const auto state = static_cast<BoatState>(boats_->state(b));
    if (boats_->tribe(b) != tribe || state != BoatState::kMoored) {
      continue;
    }
    const std::int32_t aboard = boats_->passengers(b);
    const std::int32_t dock = boats_->dock(b);
    const bool home_side = dock >= 0 && at_home(dock);

    // Loaded: across, to land them by the enemy shaman.
    if (aboard >= party || (aboard > 0 && !home_side)) {
      if (boats_->order_sail(b, landing[0], landing[1], landing[2])) {
        return AiAction::kSail;
      }
      continue;
    }
    // Empty and away: home for the next party.
    if (!home_side) {
      if (aboard == 0 && boats_->incoming(b) == 0 &&
          boats_->order_sail(b, home_dock[0], home_dock[1], home_dock[2])) {
        return AiAction::kSail;
      }
      continue;
    }
    // At home with room: the idle fighters on home ground go aboard.
    const std::int32_t room = party - aboard - boats_->incoming(b);
    if (room <= 0) {
      continue;
    }
    idle_fighters(tribe, mind.home, ids_, queue_);
    ids_.insert(ids_.end(), queue_.begin(), queue_.end());
    std::vector<std::int32_t>& boarders = queue_;
    boarders.clear();
    for (const std::int32_t f : ids_) {
      const double* at = followers_->direction(f);
      if (at_home(grid_->nearest_walkable_node(at[0], at[1], at[2]))) {
        boarders.push_back(f);
      }
    }
    if (!boarders.empty()) {
      const std::vector<std::int32_t> sent = boarders;
      if (boats_->order_board(sent, b) > 0) {
        return AiAction::kBoard;
      }
    }
  }
  return AiAction::kWait;
}

}  // namespace inkulous

#include "1inkulous/tribe_ai.hpp"

#include <algorithm>
#include <cmath>

#include "tribe_ai_internal.hpp"

namespace inkulous {

using detail::angle_between;
using detail::dot3;
using detail::node_dir;
using detail::normalize3;

std::int32_t TribeAi::strength(std::int32_t tribe, Role role) const {
  std::int32_t total = 0;
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->tribe(f) == tribe && !followers_->is_shaman(f) && followers_->role(f) == role) {
      ++total;
    }
  }
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) != tribe) {
      continue;
    }
    const auto kind = static_cast<HutKind>(huts_->kind(h));
    if (trains(kind) && hut_rules(kind).trains == role) {
      total += huts_->occupants(h) + huts_->incoming(h);
    }
  }
  return total;
}

std::int32_t TribeAi::trainer(std::int32_t tribe) const {
  const AiPersonality& wants = personality(tribe);
  const std::int32_t wood = stores_->wood(tribe);
  // A preacher, then a firewarrior, while it has fewer than it wants and a
  // hut to make one in; otherwise a warrior, as it always did.
  const std::pair<HutKind, std::int32_t> wanted[] = {
      {HutKind::kTemple, wants.preachers},
      {HutKind::kFireHut, wants.firewarriors},
  };
  for (const auto& [kind, keep] : wanted) {
    const HutRules& rules = hut_rules(kind);
    if (keep <= strength(tribe, rules.trains) || wood < rules.trainee_wood) {
      continue;
    }
    const std::int32_t hut = open_hut(tribe, kind);
    if (hut >= 0) {
      return hut;
    }
  }
  const std::int32_t hut = open_training_hut(tribe);
  return hut >= 0 && wood >= kWarriorWoodCost ? hut : -1;
}

void TribeAi::idle_fighters(std::int32_t tribe,
                            const double home[3],
                            std::vector<std::int32_t>& home_out,
                            std::vector<std::int32_t>& field_out) const {
  home_out.clear();
  field_out.clear();
  const double home_ground = personality(tribe).forage_reach / grid_->planet_radius();
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->tribe(f) != tribe || !followers_->is_fighter(f) || followers_->is_walking(f) ||
        followers_->engaged(f) || followers_->hut(f) >= 0 || !followers_->takes_orders(f)) {
      continue;
    }
    if (angle_between(followers_->direction(f), home) <= home_ground) {
      home_out.push_back(f);
    } else {
      field_out.push_back(f);
    }
  }
}

bool TribeAi::try_train(std::int32_t tribe) {
  const std::int32_t hut = trainer(tribe);
  if (hut < 0) {
    return false;
  }
  idle_braves(tribe, ids_);
  if (ids_.empty()) {
    return false;
  }
  // order_enter takes the nearest of those it is given, up to the room.
  return huts_->order_enter(ids_, hut) > 0;
}

bool TribeAi::try_garrison(std::int32_t tribe, const Mind& mind) {
  const std::int32_t tower = open_hut(tribe, HutKind::kTower);
  if (tower < 0) {
    return false;
  }
  idle_fighters(tribe, mind.home, ids_, more_);
  // A firewarrior shoots harder from a tower than a warrior throws.
  std::vector<std::int32_t>& archers = more_;
  archers.clear();
  for (const std::int32_t f : ids_) {
    if (followers_->role(f) == Role::kFirewarrior) {
      archers.push_back(f);
    }
  }
  return huts_->order_enter(archers.empty() ? ids_ : archers, tower) > 0;
}

bool TribeAi::try_defend(std::int32_t tribe, const Mind& mind) {
  if (!personality(tribe).defend) {
    return false;
  }
  // The nearest enemy inside the village: within building reach of home.
  const double village = personality(tribe).build_reach / grid_->planet_radius();
  std::int32_t intruder = -1;
  double nearest = 0.0;
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    const std::int32_t other = followers_->tribe(f);
    if (other == tribe || !valid_tribe(other) || !sees(tribe, f)) {
      continue;
    }
    const double angle = angle_between(followers_->direction(f), mind.home);
    if (angle <= village && (intruder < 0 || angle < nearest)) {
      intruder = f;
      nearest = angle;
    }
  }
  if (intruder < 0) {
    return false;
  }
  idle_fighters(tribe, mind.home, ids_, more_);
  if (ids_.empty()) {
    return false;
  }
  const double* e = followers_->direction(intruder);
  return followers_->order_attack(ids_, e[0], e[1], e[2]) > 0;
}

bool TribeAi::try_preach(std::int32_t tribe, const Mind& mind) {
  std::vector<std::int32_t>& preachers = preachers_;
  preachers.clear();
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->tribe(f) == tribe && followers_->role(f) == Role::kPreacher &&
        !followers_->is_shaman(f) && !followers_->is_walking(f) && !followers_->engaged(f) &&
        followers_->channel_target(f) < 0 && followers_->hut(f) < 0 &&
        followers_->takes_orders(f)) {
      preachers.push_back(f);
    }
  }
  if (preachers.empty()) {
    return false;
  }
  // The nearest of those a preacher can talk round, from the first of them.
  const double* from = followers_->direction(preachers.front());
  std::int32_t mark = -1;
  double nearest = 0.0;
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    const std::int32_t other = followers_->tribe(f);
    if (other == tribe || !valid_tribe(other) || followers_->is_shaman(f) || !sees(tribe, f) ||
        (followers_->role(f) != Role::kBrave && followers_->role(f) != Role::kWarrior)) {
      continue;
    }
    const double angle = angle_between(from, followers_->direction(f));
    if (mark < 0 || angle < nearest) {
      mark = f;
      nearest = angle;
    }
  }
  double at[3];
  if (mark >= 0) {
    const double* seen = followers_->direction(mark);
    at[0] = seen[0];
    at[1] = seen[1];
    at[2] = seen[2];
  } else if (!seek(tribe, mind, from, at)) {
    return false;
  }
  // An escort of the idle fighters at home walks with them.
  idle_fighters(tribe, mind.home, ids_, more_);
  const auto escort = static_cast<std::size_t>(personality(tribe).escort);
  if (ids_.size() > escort) {
    ids_.resize(escort);
  }
  ids_.insert(ids_.end(), preachers.begin(), preachers.end());
  return followers_->order_attack(ids_, at[0], at[1], at[2]) > 0;
}

bool TribeAi::seek(std::int32_t tribe, const Mind& mind, const double from[3], double out[3]) {
  if (known_enemy(tribe, from, out)) {
    return true;
  }
  // Nobody to march on: go and look, as far as feet can take them.
  flood(grid_->nearest_walkable_node(from[0], from[1], from[2]));
  return frontier(tribe, mind.home, true, true, out);
}

bool TribeAi::try_attack(std::int32_t tribe, const Mind& mind) {
  // Idle warriors out in the field are sent on at once; those still at home
  // wait until there are enough of them to march together.
  std::vector<std::int32_t>& at_home = more_;
  idle_fighters(tribe, mind.home, at_home, ids_);
  if (static_cast<std::int32_t>(at_home.size()) >= personality(tribe).muster) {
    ids_.insert(ids_.end(), at_home.begin(), at_home.end());
  }
  if (ids_.empty()) {
    return false;
  }
  const double* from = followers_->direction(ids_.front());
  double goal[3];
  if (!seek(tribe, mind, from, goal)) {
    return false;
  }
  return followers_->order_attack(ids_, goal[0], goal[1], goal[2]) > 0;
}

}  // namespace inkulous

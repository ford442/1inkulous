#include "1inkulous/tribe_ai.hpp"

#include <algorithm>
#include <cmath>

#include "tribe_ai_internal.hpp"

namespace inkulous {

using detail::angle_between;
using detail::clamp_int;
using detail::dot3;
using detail::node_dir;
using detail::normalize3;

namespace {

double clamp(double value, double low, double high, double fallback) {
  if (!std::isfinite(value)) {
    return fallback;
  }
  return value < low ? low : value > high ? high : value;
}

}  // namespace

AiPersonality sanitized(const AiPersonality& in) {
  const AiPersonality defaults;
  AiPersonality out = in;
  // A tenth of a second is two steps: quicker than that is not thinking, it
  // is twitching.
  out.think_seconds = clamp(in.think_seconds, 0.1, 30.0, defaults.think_seconds);
  out.hut_cap = clamp_int(in.hut_cap, 0, kMaxHuts);
  out.build_reach = clamp(in.build_reach, 0.05, 2.0, defaults.build_reach);
  out.forage_reach = clamp(in.forage_reach, 0.05, 3.0, defaults.forage_reach);
  out.patch = clamp_int(in.patch, 0, kMaxFollowers);
  out.muster = clamp_int(in.muster, 1, kMaxFollowers);
  out.settle = clamp_int(in.settle, 0, kMaxFollowers);
  out.preachers = clamp_int(in.preachers, 0, kMaxFollowers);
  out.firewarriors = clamp_int(in.firewarriors, 0, kMaxFollowers);
  out.towers = clamp_int(in.towers, 0, kMaxHuts);
  out.escort = clamp_int(in.escort, 0, kMaxFollowers);
  return out;
}

bool TribeAi::configure(std::int32_t tribe, const AiPersonality& personality) {
  if (!valid_tribe(tribe)) {
    return false;
  }
  personalities_[static_cast<std::size_t>(tribe)] = sanitized(personality);
  return true;
}

const AiPersonality& TribeAi::personality(std::int32_t tribe) const {
  static const AiPersonality kDefault;
  return valid_tribe(tribe) ? personalities_[static_cast<std::size_t>(tribe)] : kDefault;
}

bool TribeAi::enable(std::int32_t tribe) {
  if (!valid_tribe(tribe) || followers_ == nullptr || huts_ == nullptr) {
    return false;
  }
  Mind& mind = minds_[static_cast<std::size_t>(tribe)];
  const double* home = nullptr;
  for (std::int32_t h = 0; h < huts_->count() && home == nullptr; ++h) {
    if (huts_->tribe(h) == tribe) {
      home = huts_->direction(h);
    }
  }
  const std::int32_t shaman = followers_->shaman(tribe);
  if (home == nullptr && shaman >= 0) {
    home = followers_->direction(shaman);
  }
  if (home == nullptr) {
    return false;
  }
  mind = Mind{};
  mind.on = true;
  mind.wait = personality(tribe).think_seconds;
  mind.home[0] = home[0];
  mind.home[1] = home[1];
  mind.home[2] = home[2];
  normalize3(mind.home);
  return true;
}

void TribeAi::disable(std::int32_t tribe) {
  if (valid_tribe(tribe)) {
    minds_[static_cast<std::size_t>(tribe)].on = false;
  }
}

bool TribeAi::enabled(std::int32_t tribe) const {
  return valid_tribe(tribe) && minds_[static_cast<std::size_t>(tribe)].on;
}

AiAction TribeAi::last_action(std::int32_t tribe) const {
  return valid_tribe(tribe) ? minds_[static_cast<std::size_t>(tribe)].last : AiAction::kWait;
}

std::int32_t TribeAi::actions(std::int32_t tribe) const {
  return valid_tribe(tribe) ? minds_[static_cast<std::size_t>(tribe)].done : 0;
}

std::int32_t TribeAi::thinks(std::int32_t tribe) const {
  return valid_tribe(tribe) ? minds_[static_cast<std::size_t>(tribe)].thinks : 0;
}

void TribeAi::clear() {
  minds_.fill(Mind{});
  personalities_.fill(AiPersonality{});
}

void TribeAi::step(double dt_seconds) {
  if (grid_ == nullptr || !grid_->ready() || shamans_ == nullptr || shamans_->match_over()) {
    return;
  }
  for (std::int32_t tribe = 0; tribe < kMaxTribes; ++tribe) {
    Mind& mind = minds_[static_cast<std::size_t>(tribe)];
    if (!mind.on || followers_->fallen(tribe)) {
      continue;
    }
    mind.wait -= dt_seconds;
    if (mind.wait > 1e-9) {
      continue;
    }
    mind.wait += personality(tribe).think_seconds;
    mind.thinks += 1;
    mind.last = think(tribe, mind);
    if (mind.last != AiAction::kWait) {
      mind.done += 1;
    }
  }
}

AiAction TribeAi::think(std::int32_t tribe, Mind& mind) {
  crossing_ = Crossing{};
  if (personality(tribe).ferry && boats_ != nullptr) {
    plan_crossing(tribe, mind);
  }
  if (stop_breeding(tribe, mind)) {
    return AiAction::kSettle;
  }
  if (shaman_idle(tribe)) {
    if (try_bridge(tribe)) {
      // try_bridge says which of the two it did by whether she is casting.
      return shamans_->casting(tribe) >= 0 ? AiAction::kCast : AiAction::kToShore;
    }
    if (try_patch_spell(tribe)) {
      return AiAction::kCast;
    }
  }
  const AiAction built = try_build(tribe, mind);
  if (built != AiAction::kWait) {
    return built;
  }
  if (try_settle(tribe)) {
    return AiAction::kSettle;
  }
  if (try_chop(tribe, mind)) {
    return AiAction::kChop;
  }
  if (try_launch(tribe)) {
    return AiAction::kLaunch;
  }
  if (try_train(tribe)) {
    return AiAction::kTrain;
  }
  if (try_garrison(tribe, mind)) {
    return AiAction::kGarrison;
  }
  if (try_defend(tribe, mind)) {
    return AiAction::kDefend;
  }
  if (try_preach(tribe, mind)) {
    return AiAction::kPreach;
  }
  const AiAction ferried = try_ferry(tribe, mind);
  if (ferried != AiAction::kWait) {
    return ferried;
  }
  if (try_attack(tribe, mind)) {
    return AiAction::kAttack;
  }
  return AiAction::kWait;
}

bool TribeAi::shaman_idle(std::int32_t tribe) const {
  const std::int32_t shaman = followers_->shaman(tribe);
  return shaman >= 0 && !followers_->casting(shaman) && !followers_->is_walking(shaman);
}

std::int32_t TribeAi::enemy_shaman(std::int32_t tribe, const double from[3]) const {
  std::int32_t best = -1;
  double nearest = 0.0;
  for (std::int32_t other = 0; other < kMaxTribes; ++other) {
    if (other == tribe) {
      continue;
    }
    const std::int32_t id = followers_->shaman(other);
    if (id < 0 || !sees(tribe, id)) {
      continue;
    }
    const double angle = angle_between(from, followers_->direction(id));
    if (best < 0 || angle < nearest) {
      best = id;
      nearest = angle;
    }
  }
  return best;
}

bool TribeAi::sees(std::int32_t tribe, std::int32_t f) const {
  return vision_ == nullptr || followers_->tribe(f) == tribe ||
         vision_->sees(tribe, followers_->direction(f));
}

bool TribeAi::known_enemy(std::int32_t tribe, const double from[3], double out[3]) const {
  const double* found = nullptr;
  const std::int32_t shaman = enemy_shaman(tribe, from);
  if (shaman >= 0) {
    found = followers_->direction(shaman);
  } else {
    // A building it is already beside has been looked at: on to elsewhere.
    const double beside =
        kRoleStats[static_cast<std::size_t>(Role::kWarrior)].sight / grid_->planet_radius();
    double nearest = 0.0;
    for (std::int32_t h = 0; h < huts_->count(); ++h) {
      const std::int32_t other = huts_->tribe(h);
      if (other == tribe || !valid_tribe(other) || followers_->fallen(other) ||
          !knows(tribe, huts_->direction(h))) {
        continue;
      }
      const double angle = angle_between(from, huts_->direction(h));
      if (angle > beside && (found == nullptr || angle < nearest)) {
        found = huts_->direction(h);
        nearest = angle;
      }
    }
  }
  if (found == nullptr) {
    return false;
  }
  out[0] = found[0];
  out[1] = found[1];
  out[2] = found[2];
  return true;
}

bool TribeAi::frontier(
    std::int32_t tribe, const double home[3], bool on_foot, bool patrol, double out[3]) const {
  if (vision_ == nullptr) {
    return false;
  }
  std::int32_t unexplored = -1;
  std::int32_t unseen = -1;
  double unexplored_angle = 0.0;
  double unseen_angle = 0.0;
  for (std::int32_t node = 0; node < grid_->node_count(); ++node) {
    if (!grid_->walkable(node) || reached(node) != on_foot || vision_->visible(tribe, node)) {
      continue;
    }
    double at[3];
    node_dir(*grid_, node, at);
    const double angle = angle_between(at, home);
    if (!vision_->explored(tribe, node)) {
      if (unexplored < 0 || angle > unexplored_angle) {
        unexplored = node;
        unexplored_angle = angle;
      }
    } else if (unseen < 0 || angle > unseen_angle) {
      unseen = node;
      unseen_angle = angle;
    }
  }
  const std::int32_t node = unexplored >= 0 || !patrol ? unexplored : unseen;
  if (node < 0) {
    return false;
  }
  node_dir(*grid_, node, out);
  return true;
}

void TribeAi::flood(std::int32_t start) {
  const auto nodes = static_cast<std::size_t>(grid_->node_count());
  if (reach_stamp_.size() != nodes) {
    reach_stamp_.assign(nodes, 0);
    reach_generation_ = 0;
  }
  if (++reach_generation_ == 0) {
    std::fill(reach_stamp_.begin(), reach_stamp_.end(), 0);
    reach_generation_ = 1;
  }
  queue_.clear();
  if (start < 0 || !grid_->walkable(start)) {
    return;
  }
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  reach_stamp_[static_cast<std::size_t>(start)] = reach_generation_;
  queue_.push_back(start);
  for (std::size_t head = 0; head < queue_.size(); ++head) {
    const std::int32_t node = queue_[head];
    for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
      const std::int32_t next = neighbors[link];
      // The step routes take, diagonals and all: a pinched coast a diagonal
      // could slip across but no walker can is not a way through.
      if (reached(next) || !grid_->steppable(node, link)) {
        continue;
      }
      reach_stamp_[static_cast<std::size_t>(next)] = reach_generation_;
      queue_.push_back(next);
    }
  }
}

}  // namespace inkulous

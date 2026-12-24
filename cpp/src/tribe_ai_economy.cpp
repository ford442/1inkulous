#include "1inkulous/tribe_ai.hpp"

#include <algorithm>
#include <cmath>

#include "tribe_ai_internal.hpp"

namespace inkulous {

using detail::angle_between;
using detail::dot3;
using detail::node_dir;
using detail::normalize3;

std::int32_t TribeAi::huts_of(std::int32_t tribe, HutKind kind) const {
  std::int32_t total = 0;
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) == tribe && huts_->kind(h) == static_cast<std::int32_t>(kind)) {
      ++total;
    }
  }
  return total;
}

AiAction TribeAi::try_build(std::int32_t tribe, Mind& mind) {
  const AiPersonality& wants = personality(tribe);
  std::int32_t standing = 0;
  for (std::int32_t k = 0; k < kHutKindCount; ++k) {
    standing += huts_of(tribe, static_cast<HutKind>(k));
  }
  if (standing >= wants.hut_cap) {
    mind.pad = -1;
    return AiAction::kWait;
  }
  // A training hut before more dwellings, so there are warriors to send; but
  // the free first dwelling is taken while it is free. Then whatever else
  // the personality wants — a temple, a fire hut, its towers — before more
  // dwellings.
  HutKind kind = HutKind::kDwelling;
  if (huts_->cost(HutKind::kDwelling, tribe) > 0) {
    if (huts_of(tribe, HutKind::kTraining) == 0) {
      kind = HutKind::kTraining;
    } else if (crossing_.wanted && huts_of(tribe, HutKind::kBoatYard) == 0) {
      // Warriors first, then the yard to carry them: there is no other way
      // to the enemy.
      kind = HutKind::kBoatYard;
    } else if (wants.preachers > 0 && huts_of(tribe, HutKind::kTemple) == 0) {
      kind = HutKind::kTemple;
    } else if (wants.firewarriors > 0 && huts_of(tribe, HutKind::kFireHut) == 0) {
      kind = HutKind::kFireHut;
    } else if (huts_of(tribe, HutKind::kTower) < wants.towers) {
      kind = HutKind::kTower;
    }
  }
  if (stores_->wood(tribe) < huts_->cost(kind, tribe)) {
    return AiAction::kWait;
  }

  const double radius = grid_->planet_radius();
  auto place_on = [&](std::int32_t node) -> bool {
    double at[3];
    node_dir(*grid_, node, at);
    // Door away from home, onto open ground: a village that faces in on
    // itself packs its doorsteps into the one-node lanes between huts, and
    // whoever a hut lets out stands in the way of whoever goes in next.
    const double d = dot3(at, mind.home);
    double door[3] = {at[0] * d - mind.home[0], at[1] * d - mind.home[1], at[2] * d - mind.home[2]};
    if (!normalize3(door)) {
      door[0] = door[1] = door[2] = 0.0;
    }
    return huts_->place(at[0], at[1], at[2], door[0], door[1], door[2], tribe, kind) >= 0;
  };

  // A pad being flattened: wait for it to land, then build, or give it up.
  if (mind.pad >= 0) {
    if (shamans_->casting(tribe) == static_cast<std::int32_t>(Spell::kFlatten)) {
      return AiAction::kWait;
    }
    const std::int32_t pad = mind.pad;
    mind.pad = -1;
    double at[3];
    node_dir(*grid_, pad, at);
    if (huts_->check_site(at[0], at[1], at[2], kind, tribe) == HutSite::kOk && place_on(pad)) {
      return AiAction::kBuild;
    }
    mind.spoiled.push_back(pad);
  }

  // Nodes near home, nearest first. A yard goes on the coast, wherever on
  // the tribe's own land that is.
  const bool yard = launches(kind);
  const double reach = personality(tribe).build_reach / radius;
  ranked_.clear();
  for (std::int32_t node = 0; node < grid_->node_count(); ++node) {
    if (!grid_->walkable(node) || (yard && !at_home(node))) {
      continue;
    }
    double at[3];
    node_dir(*grid_, node, at);
    const double angle = angle_between(at, mind.home);
    if (yard || angle <= reach) {
      ranked_.emplace_back(angle, node);
    }
  }
  std::sort(ranked_.begin(), ranked_.end());
  // A yard's coast may be out of her range from home: the nearest pad she
  // could level, if she walked to it.
  std::int32_t walk_to = -1;

  // A Flatten writes a disc: keep it off every hut standing, so it never
  // drags a pad already built on.
  const double flatten = shamans_->spell_angle(Spell::kFlatten) + kHutRadius / radius;
  std::int32_t to_flatten = -1;
  for (const auto& entry : ranked_) {
    const std::int32_t node = entry.second;
    if (std::find(mind.spoiled.begin(), mind.spoiled.end(), node) != mind.spoiled.end()) {
      continue;
    }
    double at[3];
    node_dir(*grid_, node, at);
    const HutSite site = huts_->check_site(at[0], at[1], at[2], kind, tribe);
    // Only on ground it has explored. A yard's coast may be beyond that:
    // she walks down to look at it.
    if (!knows(tribe, at)) {
      if (yard && walk_to < 0 && site == HutSite::kOk) {
        walk_to = node;
      }
      continue;
    }
    if (site == HutSite::kOk) {
      return place_on(node) ? AiAction::kBuild : AiAction::kWait;
    }
    if (site != HutSite::kUneven || to_flatten >= 0) {
      continue;
    }
    bool clear = true;
    for (std::int32_t h = 0; h < huts_->count() && clear; ++h) {
      clear = angle_between(at, huts_->direction(h)) > flatten;
    }
    if (!clear) {
      continue;
    }
    // One she could flatten from where she stands, once she can pay: the
    // nearest such is the pad, and she waits for the mana rather than
    // looking further out.
    SpellTarget target;
    node_dir(*grid_, node, target.at);
    const SpellResult can = shamans_->check(Spell::kFlatten, tribe, target);
    if (can == SpellResult::kOk || can == SpellResult::kNoMana || can == SpellResult::kCooling) {
      to_flatten = node;
    } else if (yard && (can == SpellResult::kOutOfRange || can == SpellResult::kFogged) &&
               walk_to < 0) {
      walk_to = node;
    }
  }

  if (to_flatten < 0 && walk_to >= 0 && shaman_idle(tribe)) {
    // She walks down to the coast, and levels the pad from there on a later
    // think.
    double at[3];
    node_dir(*grid_, walk_to, at);
    ids_.assign(1, followers_->shaman(tribe));
    return followers_->order_move(ids_, at[0], at[1], at[2]) > 0 ? AiAction::kToShore
                                                                 : AiAction::kWait;
  }
  if (to_flatten < 0 || !shaman_idle(tribe)) {
    return AiAction::kWait;
  }
  SpellTarget target;
  node_dir(*grid_, to_flatten, target.at);
  if (shamans_->cast(Spell::kFlatten, tribe, target) != SpellResult::kOk) {
    return AiAction::kWait;
  }
  mind.pad = to_flatten;
  return AiAction::kFlatten;
}

void TribeAi::idle_braves(std::int32_t tribe, std::vector<std::int32_t>& out) const {
  out.clear();
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->tribe(f) == tribe && followers_->is_brave(f) && !followers_->is_shaman(f) &&
        !followers_->is_walking(f) && followers_->hut(f) < 0 && followers_->tree(f) < 0 &&
        followers_->takes_orders(f)) {
      out.push_back(f);
    }
  }
}

std::int32_t TribeAi::open_hut(std::int32_t tribe, HutKind kind) const {
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) == tribe && huts_->kind(h) == static_cast<std::int32_t>(kind) &&
        huts_->occupants(h) + huts_->incoming(h) < HutSet::capacity(kind)) {
      return h;
    }
  }
  return -1;
}

bool TribeAi::try_chop(std::int32_t tribe, const Mind& mind) {
  idle_braves(tribe, ids_);
  // One brave stays back for a training hut that could take him now, or a
  // yard that could build a boat, or chopping would keep every hand busy and
  // nobody would ever train.
  if (!ids_.empty() && (trainer(tribe) >= 0 || boatwright(tribe) >= 0)) {
    ids_.pop_back();
  }
  if (ids_.empty()) {
    return false;
  }

  const double reach = personality(tribe).forage_reach / grid_->planet_radius();
  ranked_.clear();
  for (std::int32_t t = 0; t < trees_->count(); ++t) {
    const double angle = angle_between(trees_->direction(t), mind.home);
    if (angle <= reach && knows(tribe, trees_->direction(t))) {
      ranked_.emplace_back(angle, t);
    }
  }
  std::sort(ranked_.begin(), ranked_.end());

  // Every idle hand at once, a tree's worth at a time, nearest trees first.
  std::int32_t sent = 0;
  for (const auto& entry : ranked_) {
    if (ids_.empty()) {
      break;
    }
    const std::int32_t tree = entry.second;
    if (trees_->order_chop(ids_, tree) <= 0) {
      continue;
    }
    std::vector<std::int32_t> rest;
    for (const std::int32_t f : ids_) {
      if (followers_->tree(f) == tree) {
        ++sent;
      } else {
        rest.push_back(f);
      }
    }
    ids_.swap(rest);
  }
  return sent > 0;
}

std::int32_t TribeAi::housed(std::int32_t tribe) const {
  std::int32_t total = 0;
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) == tribe &&
        huts_->kind(h) == static_cast<std::int32_t>(HutKind::kDwelling)) {
      total += huts_->occupants(h) + huts_->incoming(h);
    }
  }
  return total;
}

std::int32_t TribeAi::open_dwelling(std::int32_t tribe) const {
  std::int32_t best = -1;
  std::int32_t room = 0;
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) != tribe ||
        huts_->kind(h) != static_cast<std::int32_t>(HutKind::kDwelling)) {
      continue;
    }
    const std::int32_t left =
        HutSet::capacity(HutKind::kDwelling) - huts_->occupants(h) - huts_->incoming(h);
    if (left > room) {
      best = h;
      room = left;
    }
  }
  return best;
}

bool TribeAi::stop_breeding(std::int32_t tribe, const Mind& mind) {
  if (shamans_->population(tribe) < kAiPopulationTarget) {
    return false;
  }

  ids_.clear();
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    const std::int32_t hut = followers_->hut(f);
    if (followers_->tribe(f) == tribe && hut >= 0 && huts_->tribe(hut) == tribe &&
        huts_->kind(hut) == static_cast<std::int32_t>(HutKind::kDwelling)) {
      ids_.push_back(f);
    }
  }
  bool changed =
      !ids_.empty() && followers_->order_move(ids_, mind.home[0], mind.home[1], mind.home[2]) > 0;
  for (std::int32_t h = 0; h < huts_->count(); ++h) {
    if (huts_->tribe(h) == tribe &&
        huts_->kind(h) == static_cast<std::int32_t>(HutKind::kDwelling)) {
      changed = huts_->eject(h) > 0 || changed;
    }
  }
  return changed;
}

bool TribeAi::try_settle(std::int32_t tribe) {
  if (shamans_->population(tribe) >= kAiPopulationTarget) {
    return false;
  }
  const std::int32_t wanted = personality(tribe).settle - housed(tribe);
  if (wanted <= 0) {
    return false;
  }
  const std::int32_t hut = open_dwelling(tribe);
  if (hut < 0) {
    return false;
  }
  idle_braves(tribe, ids_);
  // At least one stays out to chop, or the village would house its last
  // pair of hands and never build again.
  if (ids_.size() <= 1) {
    return false;
  }
  ids_.pop_back();
  if (static_cast<std::int32_t>(ids_.size()) > wanted) {
    ids_.resize(static_cast<std::size_t>(wanted));
  }
  return huts_->order_enter(ids_, hut) > 0;
}

}  // namespace inkulous

#include "1inkulous/tribe_ai.hpp"

#include <algorithm>
#include <cmath>

namespace inkulous {
namespace {

double dot3(const double a[3], const double b[3]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

bool normalize3(double v[3]) {
  const double length = std::sqrt(dot3(v, v));
  if (!(length > 1e-12)) {
    return false;
  }
  v[0] /= length;
  v[1] /= length;
  v[2] /= length;
  return true;
}

double angle_between(const double a[3], const double b[3]) {
  const double d = dot3(a, b) / std::sqrt(dot3(a, a) * dot3(b, b));
  return std::acos(d < -1.0 ? -1.0 : d > 1.0 ? 1.0 : d);
}

void node_dir(const NavGrid& grid, std::int32_t node, double out[3]) {
  const float* d = grid.direction(node);
  out[0] = d[0];
  out[1] = d[1];
  out[2] = d[2];
  normalize3(out);
}

double clamp(double value, double low, double high, double fallback) {
  if (!std::isfinite(value)) {
    return fallback;
  }
  return value < low ? low : value > high ? high : value;
}

std::int32_t clamp_int(std::int32_t value, std::int32_t low, std::int32_t high) {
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
    if (id < 0) {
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
  const std::int32_t enemy = enemy_shaman(tribe, warrior_at);
  if (enemy < 0) {
    return false;
  }
  // Not able to pay, she does not go: no walk to the shore, no bridge.
  const SpellRules& rules = spell_rules(Spell::kLandBridge);
  if (shamans_->mana(tribe) < rules.cost || shamans_->cooldown(tribe, Spell::kLandBridge) > 0.0) {
    return false;
  }

  const double* w = warrior_at;
  flood(grid_->nearest_walkable_node(w[0], w[1], w[2]));
  const double* e = followers_->direction(enemy);
  const std::int32_t enemy_node = grid_->nearest_walkable_node(e[0], e[1], e[2]);
  if (reached(enemy_node)) {
    return false;  // A way round on foot: no gap to bridge.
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

  // The narrowest crossing from that shore onto the enemy shaman's landmass,
  // within the spell's reach: the strait, wherever it is, not just the line
  // straight at her.
  flood(enemy_node);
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
  if (result != SpellResult::kOutOfRange) {
    return false;
  }
  // Too far from the strait: she walks to the near end and casts on a later
  // think, once she is idle there.
  const std::int32_t shaman = followers_->shaman(tribe);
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
      if (other == tribe || !valid_tribe(other)) {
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
        } else {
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
    } else if (yard && can == SpellResult::kOutOfRange && walk_to < 0) {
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
    if (angle <= reach) {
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
    if (other == tribe || !valid_tribe(other)) {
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
  std::vector<std::int32_t>& preachers = queue_;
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
    if (other == tribe || !valid_tribe(other) || followers_->is_shaman(f) ||
        (followers_->role(f) != Role::kBrave && followers_->role(f) != Role::kWarrior)) {
      continue;
    }
    const double angle = angle_between(from, followers_->direction(f));
    if (mark < 0 || angle < nearest) {
      mark = f;
      nearest = angle;
    }
  }
  if (mark < 0) {
    return false;
  }
  // An escort of the idle fighters at home walks with them.
  idle_fighters(tribe, mind.home, ids_, more_);
  const auto escort = static_cast<std::size_t>(personality(tribe).escort);
  if (ids_.size() > escort) {
    ids_.resize(escort);
  }
  ids_.insert(ids_.end(), preachers.begin(), preachers.end());
  const double* at = followers_->direction(mark);
  return followers_->order_attack(ids_, at[0], at[1], at[2]) > 0;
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
  const std::int32_t enemy = enemy_shaman(tribe, followers_->direction(ids_.front()));
  if (enemy < 0) {
    return false;
  }
  const double* e = followers_->direction(enemy);
  return followers_->order_attack(ids_, e[0], e[1], e[2]) > 0;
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
  const std::int32_t enemy = enemy_shaman(tribe, mind.home);
  if (enemy < 0) {
    return;
  }
  const double* e = followers_->direction(enemy);
  const std::int32_t enemy_node = grid_->nearest_walkable_node(e[0], e[1], e[2]);
  const std::int32_t home_node =
      grid_->nearest_walkable_node(mind.home[0], mind.home[1], mind.home[2]);
  if (enemy_node < 0 || home_node < 0) {
    return;
  }
  flood(home_node);
  if (reached(enemy_node)) {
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

#include "1inkulous/huts.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

namespace inkulous {
namespace {

// Footprint samples round the centre, on the wall and halfway in. They catch
// a pond corner or a ridge the nodes alone, a cell apart, can step over.
constexpr int kSiteRingSamples = 8;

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
  const double d = dot3(a, b);
  return std::acos(d < -1.0 ? -1.0 : d > 1.0 ? 1.0 : d);
}

// Projects `v` onto the plane tangent at unit `n` and normalises it. False
// when `v` points along `n`.
bool tangent_of(const double n[3], const double v[3], double out[3]) {
  const double along = dot3(v, n);
  out[0] = v[0] - n[0] * along;
  out[1] = v[1] - n[1] * along;
  out[2] = v[2] - n[2] * along;
  return normalize3(out);
}

// Any orthonormal pair tangent at unit `n`.
void tangent_basis(const double n[3], double e1[3], double e2[3]) {
  const double helper[3] = {std::fabs(n[1]) < 0.9 ? 0.0 : 1.0, std::fabs(n[1]) < 0.9 ? 1.0 : 0.0,
                            0.0};
  tangent_of(n, helper, e1);
  e2[0] = n[1] * e1[2] - n[2] * e1[1];
  e2[1] = n[2] * e1[0] - n[0] * e1[2];
  e2[2] = n[0] * e1[1] - n[1] * e1[0];
}

// The point `angle` radians from unit `from` along unit tangent `tangent`.
void rotate_along(const double from[3], const double tangent[3], double angle, double out[3]) {
  const double c = std::cos(angle);
  const double s = std::sin(angle);
  out[0] = from[0] * c + tangent[0] * s;
  out[1] = from[1] * c + tangent[1] * s;
  out[2] = from[2] * c + tangent[2] * s;
  normalize3(out);
}

}  // namespace

void HutSet::collect_footprint(std::int32_t node) {
  footprint_scratch_.clear();
  footprint_scratch_.push_back(node);
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
    footprint_scratch_.push_back(neighbors[link]);
  }
}

HutSite HutSet::judge(const double centre[3], std::int32_t node, HutKind kind) const {
  float lowest = 0.0f;
  float highest = 0.0f;
  bool any = false;
  const auto take = [&](float height) {
    lowest = any ? std::min(lowest, height) : height;
    highest = any ? std::max(highest, height) : height;
    any = true;
  };

  for (const std::int32_t at : footprint_scratch_) {
    if (!grid_->dry(at)) {
      return HutSite::kWater;
    }
    take(grid_->height(at));
  }

  // The ground under the walls and halfway in. Inside the footprint this is
  // the nodes again; where the grid is fine enough that the walls reach past
  // them, it is the ground the mesh would stand on. Off the mesh is the edge
  // of an open patch, which the closed planet has none of.
  double e1[3];
  double e2[3];
  tangent_basis(centre, e1, e2);
  const double radius = grid_->planet_radius();
  const double footprint = hut_rules(kind).footprint;
  const double rings[2] = {footprint / radius, footprint * 0.5 / radius};
  for (const double ring : rings) {
    for (int k = 0; k < kSiteRingSamples; ++k) {
      const double theta = (static_cast<double>(k) / kSiteRingSamples) * 6.283185307179586;
      const double tangent[3] = {e1[0] * std::cos(theta) + e2[0] * std::sin(theta),
                                 e1[1] * std::cos(theta) + e2[1] * std::sin(theta),
                                 e1[2] * std::cos(theta) + e2[2] * std::sin(theta)};
      double p[3];
      rotate_along(centre, tangent, ring, p);
      const std::int32_t under = grid_->locate(p, node);
      if (under < 0) {
        return HutSite::kWater;
      }
      SurfacePoint ground;
      grid_->sample(p, under, ground);
      if (!ground.on_mesh || ground.height <= kWaterHeight) {
        return HutSite::kWater;
      }
      take(static_cast<float>(ground.height));
    }
  }

  if (highest - lowest > kHutMaxUnevenness) {
    return HutSite::kUneven;
  }

  // Taken, or touching ground that is: the lane between two huts is at least
  // a node wide.
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  for (const std::int32_t at : footprint_scratch_) {
    if (grid_->blocked(at)) {
      return HutSite::kOccupied;
    }
    for (std::int32_t link = offsets[at]; link < offsets[at + 1]; ++link) {
      if (grid_->blocked(neighbors[link])) {
        return HutSite::kOccupied;
      }
    }
  }
  return HutSite::kOk;
}

std::int32_t HutSet::cost(HutKind kind, std::int32_t tribe) const {
  if (!valid_tribe(tribe) || stores_ == nullptr) {
    return 0;
  }
  if (kind != HutKind::kDwelling) {
    return hut_rules(kind).wood;
  }
  return free_dwelling_used_[static_cast<std::size_t>(tribe)] ? kHutWoodCost : 0;
}

HutSite HutSet::check_site(double x, double y, double z, HutKind kind, std::int32_t tribe) {
  for (float& v : site_point_) {
    v = 0.0f;
  }
  if (grid_ == nullptr || !grid_->ready() || !known_hut_kind(kind)) {
    return HutSite::kNoGrid;
  }
  sync_blocked();
  // Nearest node, not nearest walkable: a click on a standing hut is that
  // hut's anchor, and so occupied, not some free node beside it.
  const std::int32_t node = grid_->nearest_node(x, y, z);
  if (node < 0) {
    return HutSite::kNoGrid;
  }
  const float* d = grid_->direction(node);
  double centre[3] = {d[0], d[1], d[2]};
  normalize3(centre);

  collect_footprint(node);
  double extent = 0.0;
  for (const std::int32_t at : footprint_scratch_) {
    const float* a = grid_->direction(at);
    const double other[3] = {a[0], a[1], a[2]};
    extent = std::max(extent, angle_between(centre, other));
  }
  site_point_[0] = static_cast<float>(centre[0]);
  site_point_[1] = static_cast<float>(centre[1]);
  site_point_[2] = static_cast<float>(centre[2]);
  site_point_[3] = static_cast<float>(extent);

  const HutSite site = judge(centre, node, kind);
  if (site != HutSite::kOk) {
    return site;
  }
  // A yard needs the sea beside it: the nearest sailable node, within reach
  // of the pad's edge.
  if (launches(kind)) {
    const std::int32_t water = grid_->nearest_sailable_node(centre[0], centre[1], centre[2]);
    if (water < 0) {
      return HutSite::kNoShore;
    }
    const float* w = grid_->direction(water);
    double at[3] = {w[0], w[1], w[2]};
    normalize3(at);
    if (angle_between(centre, at) > extent + kYardShoreReach / grid_->planet_radius()) {
      return HutSite::kNoShore;
    }
  }
  if (count() >= kMaxHuts) {
    return HutSite::kFull;
  }
  // Last, so a site the ground refuses says why the ground refuses it.
  if (stores_ != nullptr && valid_tribe(tribe) && stores_->wood(tribe) < cost(kind, tribe)) {
    return HutSite::kNoWood;
  }
  return HutSite::kOk;
}

std::int32_t HutSet::place(double x,
                           double y,
                           double z,
                           double hx,
                           double hy,
                           double hz,
                           std::int32_t tribe,
                           HutKind kind) {
  if (check_site(x, y, z, kind, tribe) != HutSite::kOk) {
    return -1;
  }
  // check_site has seen the wood is there.
  if (stores_ != nullptr && valid_tribe(tribe)) {
    stores_->spend_wood(tribe, cost(kind, tribe));
    if (kind == HutKind::kDwelling) {
      free_dwelling_used_[static_cast<std::size_t>(tribe)] = true;
    }
  }

  Hut hut;
  hut.kind = kind;
  hut.node = footprint_scratch_.front();
  hut.footprint = footprint_scratch_;
  const float* d = grid_->direction(hut.node);
  hut.dir[0] = d[0];
  hut.dir[1] = d[1];
  hut.dir[2] = d[2];
  normalize3(hut.dir);
  hut.tribe = tribe < 0 ? -1 : tribe;

  const double wanted[3] = {hx, hy, hz};
  if (!tangent_of(hut.dir, wanted, hut.heading)) {
    double e2[3];
    tangent_basis(hut.dir, hut.heading, e2);
  }

  // The door is a body's width past the furthest footprint node; arrival is
  // anywhere out to the ring of free nodes round the pad, and a little more,
  // so a group packed round the door all count as there.
  const double radius = grid_->planet_radius();
  const auto extent = static_cast<double>(site_point_[3]);
  double ring = extent;
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  for (const std::int32_t at : hut.footprint) {
    for (std::int32_t link = offsets[at]; link < offsets[at + 1]; ++link) {
      const float* a = grid_->direction(neighbors[link]);
      const double other[3] = {a[0], a[1], a[2]};
      ring = std::max(ring, angle_between(hut.dir, other));
    }
  }
  hut.door = extent + kFollowerSpacing / radius;
  hut.reach = ring + kFollowerSpacing * 1.5 / radius;
  if (launches(kind)) {
    hut.shore = extent + kYardShoreReach / radius;
  }

  huts_.push_back(std::move(hut));
  if (followers_ != nullptr && followers_->events() != nullptr) {
    StepEvent event = make_event(EventType::kHutPlaced, tribe, huts_.back().dir);
    event.kind = static_cast<float>(kind);
    followers_->events()->add(event);
  }
  mark(huts_.back(), true);
  if (followers_ != nullptr) {
    followers_->step_off_blocked();
  }
  refresh_instances();
  return count() - 1;
}

void HutSet::mark(const Hut& hut, bool blocked) {
  const std::int32_t nodes = grid_ != nullptr ? grid_->node_count() : 0;
  for (const std::int32_t at : hut.footprint) {
    if (at >= 0 && at < nodes) {
      grid_->set_blocked(at, blocked);
    }
  }
}

void HutSet::sync_blocked() {
  if (grid_ == nullptr || grid_->topology_generation() == marked_generation_) {
    return;
  }
  marked_generation_ = grid_->topology_generation();
  for (const Hut& hut : huts_) {
    mark(hut, true);
  }
}

void HutSet::clear() {
  if (grid_ != nullptr && grid_->topology_generation() == marked_generation_) {
    for (const Hut& hut : huts_) {
      mark(hut, false);
    }
  }
  huts_.clear();
  instances_.clear();
  free_dwelling_used_.fill(false);
  if (followers_ != nullptr) {
    followers_->clear_huts();
  }
}

std::int32_t HutSet::occupants(std::int32_t id) const {
  if (id < 0 || id >= count()) {
    return -1;
  }
  return huts_[static_cast<std::size_t>(id)].occupants;
}

std::int32_t HutSet::tribe(std::int32_t id) const {
  if (id < 0 || id >= count()) {
    return -1;
  }
  return huts_[static_cast<std::size_t>(id)].tribe;
}

std::int32_t HutSet::kind(std::int32_t id) const {
  if (id < 0 || id >= count()) {
    return -1;
  }
  return static_cast<std::int32_t>(huts_[static_cast<std::size_t>(id)].kind);
}

std::int32_t HutSet::housed() const {
  std::int32_t total = 0;
  for (const Hut& hut : huts_) {
    total += hut.occupants;
  }
  return total;
}

std::int32_t HutSet::garrison(std::int32_t id) const {
  if (id < 0 || id >= count()) {
    return -1;
  }
  const Hut& hut = huts_[static_cast<std::size_t>(id)];
  if (!hut_rules(hut.kind).garrison || hut.occupants <= 0) {
    return -1;
  }
  return static_cast<std::int32_t>(hut.garrison);
}

std::int32_t HutSet::incoming(std::int32_t id) const {
  std::int32_t total = 0;
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->hut(f) == id) {
      ++total;
    }
  }
  return total;
}

std::int32_t HutSet::order_enter_selected(std::int32_t id) {
  if (followers_ == nullptr) {
    return 0;
  }
  std::vector<std::int32_t> ids;
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->selected(f)) {
      ids.push_back(f);
    }
  }
  return order_enter(ids, id);
}

std::int32_t HutSet::order_enter(const std::vector<std::int32_t>& ids, std::int32_t id) {
  if (followers_ == nullptr || grid_ == nullptr || !grid_->ready() || id < 0 || id >= count()) {
    return 0;
  }
  Hut& hut = huts_[static_cast<std::size_t>(id)];

  const std::int32_t room = capacity(hut.kind) - hut.occupants - incoming(id);
  if (room <= 0) {
    return 0;
  }

  // Braves not already on their way in, nearest first.
  std::vector<std::pair<double, std::int32_t>> candidates;
  for (const std::int32_t f : ids) {
    // The shaman stays out: she has spells to cast, not children to raise.
    // So does anyone trained already — except into a tower, which takes a
    // fighter and nobody else.
    const bool fits =
        hut_rules(hut.kind).garrison ? followers_->is_fighter(f) : followers_->is_brave(f);
    if (!followers_->takes_orders(f) || followers_->hut(f) == id || followers_->is_shaman(f) ||
        !fits) {
      continue;
    }
    candidates.emplace_back(angle_between(followers_->direction(f), hut.dir), f);
  }
  if (candidates.empty()) {
    return 0;
  }
  std::sort(candidates.begin(), candidates.end());

  // Claimed now, not on arrival, so a second order before anyone gets there
  // still fills it with one tribe.
  if (hut.tribe < 0) {
    hut.tribe = followers_->tribe(candidates.front().second);
  }
  // Paid on the way in, not now; but nobody walks over to find the tribe
  // cannot pay.
  if (works(hut.kind) && stores_ != nullptr && stores_->wood(hut.tribe) < entry_wood(hut.kind)) {
    return 0;
  }

  std::vector<std::int32_t> chosen;
  for (const auto& candidate : candidates) {
    if (static_cast<std::int32_t>(chosen.size()) >= room) {
      break;
    }
    if (followers_->tribe(candidate.second) == hut.tribe) {
      chosen.push_back(candidate.second);
    }
  }
  if (chosen.empty()) {
    return 0;
  }

  // An ordinary move to the door — the formation packs round it, inside entry
  // reach, and the route goes round the pad to get there — and then the hut
  // is remembered. The move clears any hut they were heading for before, so
  // it has to go first.
  double door[3];
  door_point(hut, door);
  followers_->order_move(chosen, door[0], door[1], door[2]);
  for (const std::int32_t f : chosen) {
    followers_->set_hut(f, id);
  }
  refresh_instances();
  return static_cast<std::int32_t>(chosen.size());
}

void HutSet::door_point(const Hut& hut, double out[3]) const {
  rotate_along(hut.dir, hut.heading, hut.door, out);
}

void HutSet::admit_arrivals() {
  bool changed = false;

  // From the top down: going inside removes the follower, which shifts every
  // id above it.
  for (std::int32_t f = followers_->count() - 1; f >= 0; --f) {
    const std::int32_t id = followers_->hut(f);
    if (id < 0) {
      continue;
    }
    if (id >= count()) {
      followers_->set_hut(f, -1);
      continue;
    }

    Hut& hut = huts_[static_cast<std::size_t>(id)];
    if (angle_between(followers_->direction(f), hut.dir) <= hut.reach) {
      const std::int32_t tribe = followers_->tribe(f);
      const bool room = hut.occupants < capacity(hut.kind) && (hut.tribe < 0 || hut.tribe == tribe);
      // A trainee pays for its kit at the door; a tribe that spent the wood
      // while it walked leaves it outside.
      const bool paid = room && (!works(hut.kind) || stores_ == nullptr ||
                                 stores_->spend_wood(tribe, entry_wood(hut.kind)));
      if (paid) {
        hut.tribe = tribe;
        hut.occupants += 1;
        if (works(hut.kind)) {
          hut.training = 0.0;
        }
        if (hut_rules(hut.kind).garrison) {
          hut.garrison = followers_->role(f);
          hut.shot_wait = 0.0;
        }
        followers_->remove(f);
        changed = true;
      } else {
        // Filled up by someone else on the way, or nothing to pay with. It
        // stays at the door.
        followers_->set_hut(f, -1);
      }
      continue;
    }

    // Stopped short — no way in, or it gave up — so the order is over.
    if (!followers_->is_walking(f)) {
      followers_->set_hut(f, -1);
    }
  }

  if (changed) {
    refresh_instances();
  }
}

void HutSet::breed(double dt_seconds) {
  bool changed = false;

  for (Hut& hut : huts_) {
    if (hut.kind != HutKind::kDwelling || hut.occupants <= 0 || hut.tribe < 0) {
      hut.breeding = 0.0;
      continue;
    }

    hut.breeding += dt_seconds * static_cast<double>(hut.occupants) / kHutBreedSeconds;
    while (hut.breeding >= 1.0) {
      double step_out[3];
      door_point(hut, step_out);
      if (followers_->spawn_at(step_out, hut.tribe) < 0) {
        // No room in the world, or no ground at the door. Hold the birth and
        // try again next step rather than piling them up.
        hut.breeding = 1.0;
        break;
      }
      if (followers_->events() != nullptr) {
        followers_->events()->add(make_event(EventType::kBirth, hut.tribe, step_out));
      }
      hut.breeding -= 1.0;
      changed = true;
    }
  }

  if (changed) {
    refresh_instances();
  }
}

void HutSet::launch(Hut& hut) {
  const std::int32_t boat = boats_ != nullptr ? boats_->launch(hut.dir, hut.shore, hut.tribe) : -1;
  if (boat < 0) {
    // No room on the water, or the water has gone: the boat waits, built,
    // until there is.
    hut.training = 1.0;
    return;
  }
  double step_out[3];
  door_point(hut, step_out);
  // The builder walks back out. With the follower set full he stays in, and
  // the boat is launched all the same.
  if (followers_->spawn_at(step_out, hut.tribe) >= 0) {
    hut.occupants -= 1;
  }
  hut.training = 0.0;
}

void HutSet::train(double dt_seconds) {
  bool changed = false;

  for (Hut& hut : huts_) {
    if (!works(hut.kind) || hut.occupants <= 0 || hut.tribe < 0) {
      hut.training = 0.0;
      continue;
    }
    const HutRules& rules = hut_rules(hut.kind);
    hut.training += dt_seconds / work_seconds(hut.kind);
    if (hut.training < 1.0) {
      continue;
    }
    if (launches(hut.kind)) {
      launch(hut);
      changed = true;
      continue;
    }
    double step_out[3];
    door_point(hut, step_out);
    const std::int32_t trained = followers_->spawn_at(step_out, hut.tribe);
    if (trained < 0) {
      // No room in the world: the trainee waits, trained, until there is.
      hut.training = 1.0;
      continue;
    }
    followers_->set_role(trained, rules.trains);
    if (followers_->events() != nullptr) {
      StepEvent event = make_event(EventType::kWarriorTrained, hut.tribe, step_out);
      event.role = static_cast<float>(rules.trains);
      event.kind = static_cast<float>(hut.kind);
      followers_->events()->add(event);
    }
    hut.occupants -= 1;
    hut.training = 0.0;
    changed = true;
  }

  if (changed) {
    refresh_instances();
  }
}

void HutSet::guard(double dt_seconds) {
  // Every manned tower picks its mark from where the step left everyone, and
  // the bolts land together, as the fight's blows do.
  volley_.clear();
  const double radius = grid_->planet_radius();
  const double reach = kTowerReach / radius;
  for (Hut& hut : huts_) {
    if (!hut_rules(hut.kind).garrison || hut.occupants <= 0 || hut.tribe < 0 ||
        followers_->fallen(hut.tribe)) {
      hut.shot_wait = 0.0;
      continue;
    }
    if (hut.shot_wait > 0.0) {
      hut.shot_wait = std::max(0.0, hut.shot_wait - dt_seconds);
      continue;
    }
    std::int32_t target = -1;
    double nearest = 0.0;
    for (std::int32_t f = 0; f < followers_->count(); ++f) {
      if (followers_->tribe(f) == hut.tribe || followers_->health(f) <= 0.0) {
        continue;
      }
      const double angle = angle_between(hut.dir, followers_->direction(f));
      if (angle <= reach && (target < 0 || angle < nearest)) {
        target = f;
        nearest = angle;
      }
    }
    if (target < 0) {
      continue;
    }
    const RoleStats& stats = role_stats(hut.garrison);
    const bool archer = stats.shot_damage > 0.0;
    const double damage = archer ? stats.shot_damage : kTowerShotDamage;
    hut.shot_wait = archer ? stats.shot_seconds : kTowerShotSeconds;
    // No one to answer: the shot comes from a building, not a follower.
    volley_.push_back({target, hut.tribe, -1, DamageKind::kBuilding, damage});
    if (followers_->events() != nullptr) {
      StepEvent event =
          make_event(EventType::kBolt, followers_->tribe(target), followers_->direction(target));
      event.source_tribe = static_cast<float>(hut.tribe);
      event.kind = static_cast<float>(DamageKind::kBuilding);
      event.role = static_cast<float>(hut.garrison);
      event.amount = static_cast<float>(damage);
      set_origin(event, hut.dir);
      followers_->events()->add(event);
    }
  }
  if (!volley_.empty()) {
    followers_->apply_damage(volley_);
  }
}

std::int32_t HutSet::eject(std::int32_t id) {
  if (followers_ == nullptr || grid_ == nullptr || !grid_->ready() || id < 0 || id >= count()) {
    return 0;
  }
  Hut& hut = huts_[static_cast<std::size_t>(id)];
  // A fallen tribe's huts take no more orders than its people do.
  if (followers_->fallen(hut.tribe)) {
    return 0;
  }
  std::int32_t out = 0;
  while (hut.occupants > 0) {
    double step_out[3];
    door_point(hut, step_out);
    // Out as braves, the way they went in, but a tower's garrison as what he
    // was; separation spreads them from the doorstep as it does a newborn.
    const std::int32_t left = followers_->spawn_at(step_out, hut.tribe);
    if (left < 0) {
      break;
    }
    if (hut_rules(hut.kind).garrison) {
      followers_->set_role(left, hut.garrison);
      hut.shot_wait = 0.0;
    }
    hut.occupants -= 1;
    out += 1;
    if (works(hut.kind)) {
      // Training, or the boat, is abandoned and the wood goes back on the
      // pile.
      hut.training = 0.0;
      if (stores_ != nullptr) {
        stores_->add_wood(hut.tribe, entry_wood(hut.kind));
      }
    }
  }
  if (out > 0) {
    refresh_instances();
  }
  return out;
}

void HutSet::step(double dt_seconds) {
  if (grid_ == nullptr || followers_ == nullptr || !grid_->ready() || !(dt_seconds > 0.0)) {
    return;
  }
  sync_blocked();
  admit_arrivals();
  breed(dt_seconds);
  train(dt_seconds);
  guard(dt_seconds);
}

void HutSet::refresh_instances() {
  const std::size_t needed = huts_.size() * static_cast<std::size_t>(kHutInstanceFloats);
  if (instances_.size() != needed) {
    instances_.resize(needed);
  }

  const bool ground = grid_ != nullptr && grid_->ready();
  const double radius = grid_ != nullptr ? grid_->planet_radius() : 1.0;
  const std::int32_t nodes = grid_ != nullptr ? grid_->node_count() : 0;

  for (std::size_t i = 0; i < huts_.size(); ++i) {
    const Hut& hut = huts_[i];
    // The anchor's height, read live: a stroke that raises the node raises
    // the hut on the next refresh.
    const double height =
        ground && hut.node >= 0 && hut.node < nodes ? grid_->height(hut.node) : 0.0;

    float* out = &instances_[i * static_cast<std::size_t>(kHutInstanceFloats)];
    const double r = radius + height;
    out[0] = static_cast<float>(hut.dir[0] * r);
    out[1] = static_cast<float>(hut.dir[1] * r);
    out[2] = static_cast<float>(hut.dir[2] * r);
    out[3] = static_cast<float>(hut.heading[0]);
    out[4] = static_cast<float>(hut.heading[1]);
    out[5] = static_cast<float>(hut.heading[2]);
    out[6] = static_cast<float>(hut.tribe);
    out[7] = static_cast<float>(hut.occupants);
    out[8] = static_cast<float>(static_cast<std::int32_t>(hut.kind));
  }
}

}  // namespace inkulous

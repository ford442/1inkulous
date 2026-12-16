// Boats: launching, boarding, sailing the sea layer, landing a party, being
// beached by the ground coming up and sunk by lightning. The sea layer itself
// is NavGrid's (nav.hpp); the vector helpers and the pose interpolation are
// the followers' own (follower_internal.hpp, FollowerSet::mark_step).

#include "1inkulous/boats.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

#include "follower_internal.hpp"

namespace inkulous {

using namespace detail;

namespace {

// Re-routes a boat may make, with no waypoint reached in between, before it
// gives its course up and heaves to.
constexpr std::int32_t kBoatRepaths = 3;

void node_dir(const NavGrid& grid, std::int32_t node, double out[3]) {
  const float* d = grid.direction(node);
  out[0] = d[0];
  out[1] = d[1];
  out[2] = d[2];
  normalize3(out);
}

NavPoint node_point(const NavGrid& grid, std::int32_t node) {
  NavPoint point;
  node_dir(grid, node, point.dir);
  point.node = node;
  return point;
}

}  // namespace

std::int32_t BoatSet::spawn(double x, double y, double z, std::int32_t tribe) {
  if (grid_ == nullptr || !grid_->ready() || !valid_tribe(tribe) || count() >= kMaxBoats) {
    return -1;
  }
  const std::int32_t node = grid_->nearest_sailable_node(x, y, z);
  if (node < 0) {
    return -1;
  }
  Boat boat;
  node_dir(*grid_, node, boat.dir);
  boat.node = node;
  boat.tribe = tribe;
  boat.goal = node_point(*grid_, node);
  // Bow out to sea: away from wherever it was asked for, which for a yard's
  // launch is the yard on the shore.
  double away[3] = {boat.dir[0] - x, boat.dir[1] - y, boat.dir[2] - z};
  flatten(away, boat.dir);
  if (normalize3(away)) {
    boat.heading[0] = away[0];
    boat.heading[1] = away[1];
    boat.heading[2] = away[2];
  } else {
    double e2[3];
    tangent_basis(boat.dir, boat.heading, e2);
  }
  boats_.push_back(std::move(boat));
  refresh_instances();
  return count() - 1;
}

std::int32_t BoatSet::launch(const double near[3], double reach, std::int32_t tribe) {
  if (grid_ == nullptr || !grid_->ready()) {
    return -1;
  }
  const std::int32_t node = grid_->nearest_sailable_node(near[0], near[1], near[2]);
  if (node < 0) {
    return -1;
  }
  double at[3];
  node_dir(*grid_, node, at);
  if (angle_between(at, near) > reach) {
    return -1;
  }
  const std::int32_t id = spawn(near[0], near[1], near[2], tribe);
  if (id >= 0 && followers_ != nullptr && followers_->events() != nullptr) {
    StepEvent event = make_event(EventType::kBoatLaunched, tribe, direction(id));
    event.kind = static_cast<float>(Vehicle::kBoat);
    set_origin(event, near);
    followers_->events()->add(event);
  }
  return id;
}

void BoatSet::clear() {
  boats_.clear();
  instances_.clear();
  if (followers_ != nullptr) {
    followers_->clear_boats();
  }
}

std::int32_t BoatSet::tribe(std::int32_t id) const {
  return id >= 0 && id < count() ? boats_[static_cast<std::size_t>(id)].tribe : -1;
}

std::int32_t BoatSet::state(std::int32_t id) const {
  return id >= 0 && id < count()
             ? static_cast<std::int32_t>(boats_[static_cast<std::size_t>(id)].state)
             : -1;
}

std::int32_t BoatSet::passengers(std::int32_t id) const {
  return id >= 0 && id < count()
             ? static_cast<std::int32_t>(boats_[static_cast<std::size_t>(id)].passengers.size())
             : -1;
}

double BoatSet::health(std::int32_t id) const {
  return id >= 0 && id < count() ? boats_[static_cast<std::size_t>(id)].health : 0.0;
}

void BoatSet::set_health(std::int32_t id, double health) {
  if (id < 0 || id >= count()) {
    return;
  }
  boats_[static_cast<std::size_t>(id)].health =
      std::max(0.0, std::min(kBoatHealth, std::isfinite(health) ? health : 0.0));
  refresh_instances();
}

std::int32_t BoatSet::passenger_role(std::int32_t id, std::int32_t slot) const {
  if (id < 0 || id >= count()) {
    return -1;
  }
  const Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (slot < 0 || slot >= static_cast<std::int32_t>(boat.passengers.size())) {
    return -1;
  }
  return static_cast<std::int32_t>(boat.passengers[static_cast<std::size_t>(slot)].role);
}

std::int32_t BoatSet::aboard(std::int32_t tribe) const {
  std::int32_t total = 0;
  for (const Boat& boat : boats_) {
    if (boat.tribe == tribe) {
      total += static_cast<std::int32_t>(boat.passengers.size());
    }
  }
  return total;
}

std::int32_t BoatSet::incoming(std::int32_t id) const {
  std::int32_t total = 0;
  if (followers_ == nullptr) {
    return 0;
  }
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->boat(f) == id && followers_->passage(f) == Passage::kEmbarking) {
      ++total;
    }
  }
  return total;
}

std::int32_t BoatSet::dock(std::int32_t id) const {
  if (grid_ == nullptr || !grid_->ready() || id < 0 || id >= count()) {
    return -1;
  }
  const Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (boat.state != BoatState::kMoored) {
    return -1;
  }
  const std::int32_t node = grid_->nearest_dockside_node(boat.dir[0], boat.dir[1], boat.dir[2]);
  if (node < 0) {
    return -1;
  }
  double at[3];
  node_dir(*grid_, node, at);
  return angle_between(at, boat.dir) * grid_->planet_radius() <= kDockReach ? node : -1;
}

std::int32_t BoatSet::order_board_selected(std::int32_t id) {
  if (followers_ == nullptr) {
    return 0;
  }
  ids_scratch_.clear();
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->selected(f)) {
      ids_scratch_.push_back(f);
    }
  }
  const std::vector<std::int32_t> ids = ids_scratch_;
  return order_board(ids, id);
}

std::int32_t BoatSet::order_board(const std::vector<std::int32_t>& ids, std::int32_t id) {
  if (followers_ == nullptr || id < 0 || id >= count()) {
    return 0;
  }
  const Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (followers_->fallen(boat.tribe)) {
    return 0;
  }
  const std::int32_t at = dock(id);
  if (at < 0) {
    return 0;
  }
  const std::int32_t room =
      kBoatCapacity - static_cast<std::int32_t>(boat.passengers.size()) - incoming(id);
  if (room <= 0) {
    return 0;
  }

  std::vector<std::pair<double, std::int32_t>> candidates;
  for (const std::int32_t f : ids) {
    if (!followers_->takes_orders(f) || followers_->is_shaman(f) ||
        followers_->tribe(f) != boat.tribe ||
        (followers_->boat(f) == id && followers_->passage(f) == Passage::kEmbarking)) {
      continue;
    }
    candidates.emplace_back(angle_between(followers_->direction(f), boat.dir), f);
  }
  std::sort(candidates.begin(), candidates.end());
  std::vector<std::int32_t> chosen;
  for (const auto& candidate : candidates) {
    if (static_cast<std::int32_t>(chosen.size()) >= room) {
      break;
    }
    chosen.push_back(candidate.second);
  }
  if (chosen.empty()) {
    return 0;
  }
  // An ordinary move to the dock — which drops whatever else they were doing
  // — and then the boat is remembered.
  double where[3];
  node_dir(*grid_, at, where);
  followers_->order_move(chosen, where[0], where[1], where[2]);
  for (const std::int32_t f : chosen) {
    followers_->set_passage(f, id, Passage::kEmbarking);
  }
  return static_cast<std::int32_t>(chosen.size());
}

bool BoatSet::plot(Boat& boat, const NavPoint& goal) {
  const std::int32_t start =
      grid_->sailable(boat.node)
          ? boat.node
          : grid_->nearest_sailable_node(boat.dir[0], boat.dir[1], boat.dir[2]);
  if (start < 0 || goal.node < 0 ||
      !grid_->find_path(start, goal.node, path_scratch_, NavLayer::kSea)) {
    return false;
  }
  NavPoint from;
  from.dir[0] = boat.dir[0];
  from.dir[1] = boat.dir[1];
  from.dir[2] = boat.dir[2];
  from.node = start;
  grid_->smooth_path(from, path_scratch_, goal, boat.path, NavLayer::kSea);
  boat.path_index = 0;
  boat.goal = goal;
  return true;
}

bool BoatSet::order_sail(std::int32_t id, double x, double y, double z) {
  if (grid_ == nullptr || !grid_->ready() || followers_ == nullptr || id < 0 || id >= count()) {
    return false;
  }
  Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (boat.state == BoatState::kBeached || followers_->fallen(boat.tribe)) {
    return false;
  }
  double target[3] = {x, y, z};
  if (!normalize3(target)) {
    return false;
  }

  // Sent at land: to the water off the coast nearest the point, to land
  // there. Sent at sea: to the water nearest the point.
  const std::int32_t under = grid_->nearest_node(target[0], target[1], target[2]);
  std::int32_t landing = -1;
  std::int32_t goal = -1;
  if (under >= 0 && grid_->dry(under)) {
    landing = grid_->nearest_dockside_node(target[0], target[1], target[2]);
    if (landing < 0) {
      return false;
    }
    double at[3];
    node_dir(*grid_, landing, at);
    goal = grid_->nearest_sailable_node(at[0], at[1], at[2]);
  } else {
    goal = grid_->nearest_sailable_node(target[0], target[1], target[2]);
  }
  if (goal < 0) {
    return false;
  }
  const BoatState was = boat.state;
  if (!plot(boat, node_point(*grid_, goal))) {
    return false;
  }
  boat.repaths = 0;
  boat.landing = landing;
  for (int k = 0; k < 3; ++k) {
    boat.ashore[k] = landing >= 0 ? target[k] : 0.0;
  }
  boat.state = landing >= 0 ? BoatState::kLanding : BoatState::kSailing;
  // Whoever was walking down to board a boat that has cast off is left on
  // the quay.
  for (std::int32_t f = 0; f < followers_->count(); ++f) {
    if (followers_->boat(f) == id && followers_->passage(f) == Passage::kEmbarking) {
      followers_->set_passage(f, -1, Passage::kNone);
    }
  }
  if (was == BoatState::kMoored && followers_->events() != nullptr) {
    StepEvent event = make_event(EventType::kBoatSailed, boat.tribe, boat.dir);
    event.kind = static_cast<float>(Vehicle::kBoat);
    event.value = static_cast<float>(boat.passengers.size());
    followers_->events()->add(event);
  }
  refresh_instances();
  return true;
}

void BoatSet::strike(std::int32_t id, double damage, std::int32_t source_tribe) {
  if (id < 0 || id >= count() || !(damage > 0.0)) {
    return;
  }
  Boat& boat = boats_[static_cast<std::size_t>(id)];
  boat.health = std::max(0.0, boat.health - damage);
  boat.struck_by = source_tribe;
}

std::int32_t BoatSet::nearest(const double centre[3], double angle, double& out_angle) const {
  std::int32_t best = -1;
  out_angle = 0.0;
  for (std::int32_t id = 0; id < count(); ++id) {
    const Boat& boat = boats_[static_cast<std::size_t>(id)];
    if (boat.health <= 0.0) {
      continue;
    }
    const double a = angle_between(centre, boat.dir);
    if (a <= angle && (best < 0 || a < out_angle)) {
      best = id;
      out_angle = a;
    }
  }
  return best;
}

void BoatSet::sail(Boat& boat, double dt_seconds) {
  const double radius = grid_->planet_radius();
  double budget = followers_->speed() * kVehicleRules[kBoatRow].speed * dt_seconds / radius;
  const double was[3] = {boat.dir[0], boat.dir[1], boat.dir[2]};

  while (budget > 1e-12 && sailing(boat)) {
    const NavPoint waypoint = boat.path[boat.path_index];
    const double angle = angle_between(boat.dir, waypoint.dir);
    double target[3];
    double used = budget;
    if (angle <= budget) {
      target[0] = waypoint.dir[0];
      target[1] = waypoint.dir[1];
      target[2] = waypoint.dir[2];
      used = angle;
    } else {
      double toward[3];
      if (!tangent_towards(boat.dir, waypoint.dir, toward)) {
        break;
      }
      rotate_along(boat.dir, toward, budget, target);
    }

    const std::int32_t node = grid_->locate(target, boat.node);
    SurfacePoint water;
    if (node < 0 || !grid_->afloat(target, node, kStepSupport, water)) {
      // Something has come up in the way since the course was plotted: plot
      // it again from here, a few times, then heave to.
      if (boat.repaths >= kBoatRepaths || !plot(boat, boat.goal)) {
        boat.path.clear();
        boat.path_index = 0;
      }
      boat.repaths += 1;
      break;
    }
    boat.dir[0] = target[0];
    boat.dir[1] = target[1];
    boat.dir[2] = target[2];
    boat.node = node;
    budget -= used;
    if (angle <= used + 1e-12) {
      boat.path_index += 1;
      boat.repaths = 0;
    }
  }

  double moved[3] = {boat.dir[0] - was[0], boat.dir[1] - was[1], boat.dir[2] - was[2]};
  flatten(moved, boat.dir);
  if (normalize3(moved)) {
    // A hull turns slower than a walker.
    boat.heading[0] = boat.heading[0] * 0.75 + moved[0] * 0.25;
    boat.heading[1] = boat.heading[1] * 0.75 + moved[1] * 0.25;
    boat.heading[2] = boat.heading[2] * 0.75 + moved[2] * 0.25;
  }
  flatten(boat.heading, boat.dir);
  if (!normalize3(boat.heading)) {
    double e2[3];
    tangent_basis(boat.dir, boat.heading, e2);
  }
}

std::int32_t BoatSet::disembark(std::int32_t id, std::int32_t dock_node, const double* ashore) {
  Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (dock_node < 0 || boat.passengers.empty()) {
    return 0;
  }
  double step_off[3];
  node_dir(*grid_, dock_node, step_off);
  std::vector<std::int32_t>& landed = ids_scratch_;
  landed.clear();
  // Off in the order they came aboard, as far as the follower ceiling allows;
  // whoever does not fit stays aboard.
  std::size_t off = 0;
  for (; off < boat.passengers.size(); ++off) {
    const Passenger& passenger = boat.passengers[off];
    const std::int32_t f = followers_->spawn_at(step_off, boat.tribe);
    if (f < 0) {
      break;
    }
    followers_->set_role(f, passenger.role);
    followers_->set_health(f, passenger.health);
    landed.push_back(f);
  }
  boat.passengers.erase(boat.passengers.begin(),
                        boat.passengers.begin() + static_cast<std::ptrdiff_t>(off));
  if (landed.empty()) {
    return 0;
  }
  if (ashore != nullptr) {
    const std::vector<std::int32_t> walkers = landed;
    followers_->order_move(walkers, ashore[0], ashore[1], ashore[2]);
    landed = walkers;
  }
  for (const std::int32_t f : landed) {
    followers_->set_passage(f, id, Passage::kDisembarking);
  }
  if (followers_->events() != nullptr) {
    StepEvent event = make_event(EventType::kBoatLanded, boat.tribe, step_off);
    event.kind = static_cast<float>(Vehicle::kBoat);
    event.value = static_cast<float>(landed.size());
    set_origin(event, boat.dir);
    followers_->events()->add(event);
  }
  return static_cast<std::int32_t>(landed.size());
}

void BoatSet::float_or_beach(std::int32_t id) {
  Boat& boat = boats_[static_cast<std::size_t>(id)];
  const std::int32_t node = grid_->locate(boat.dir, boat.node);
  if (node >= 0) {
    boat.node = node;
  }
  SurfacePoint water;
  const bool afloat = node >= 0 && grid_->afloat(boat.dir, node, kStepSupport, water);
  if (afloat) {
    if (boat.state == BoatState::kBeached) {
      // Water has come back under it.
      boat.state = BoatState::kMoored;
    }
    return;
  }
  if (boat.state == BoatState::kBeached) {
    return;
  }
  // The ground came up under it. It stops where it is, and everyone aboard
  // steps off onto the nearest ground they can stand on — which is usually
  // the very ground that beached it.
  boat.state = BoatState::kBeached;
  boat.path.clear();
  boat.path_index = 0;
  boat.landing = -1;
  const std::int32_t ground = grid_->nearest_walkable_node(boat.dir[0], boat.dir[1], boat.dir[2]);
  disembark(id, ground, nullptr);
}

void BoatSet::board_arrivals() {
  const double radius = grid_->planet_radius();
  // From the top down: going aboard removes the follower, shifting every id
  // above it.
  for (std::int32_t f = followers_->count() - 1; f >= 0; --f) {
    const std::int32_t id = followers_->boat(f);
    const Passage passage = followers_->passage(f);
    if (id < 0 || passage == Passage::kNone) {
      continue;
    }
    if (id >= count()) {
      followers_->set_passage(f, -1, Passage::kNone);
      continue;
    }
    if (passage == Passage::kDisembarking) {
      // Ashore once the walk up the beach is done.
      if (!followers_->is_walking(f)) {
        followers_->set_passage(f, -1, Passage::kNone);
      }
      continue;
    }
    Boat& boat = boats_[static_cast<std::size_t>(id)];
    const bool alongside =
        boat.state == BoatState::kMoored &&
        angle_between(followers_->direction(f), boat.dir) * radius <= kBoardReach;
    if (alongside && static_cast<std::int32_t>(boat.passengers.size()) < kBoatCapacity &&
        followers_->tribe(f) == boat.tribe) {
      Passenger passenger;
      passenger.role = followers_->role(f);
      passenger.health = followers_->health(f);
      boat.passengers.push_back(passenger);
      followers_->remove(f);
      continue;
    }
    // Stopped short, or the boat is full or gone: the order is over.
    if (!followers_->is_walking(f) || alongside) {
      followers_->set_passage(f, -1, Passage::kNone);
    }
  }
}

void BoatSet::separate() {
  const double radius = grid_->planet_radius();
  const double spacing = kBoatSpacing / radius;
  for (std::size_t i = 0; i < boats_.size(); ++i) {
    for (std::size_t j = i + 1; j < boats_.size(); ++j) {
      Boat& a = boats_[i];
      Boat& b = boats_[j];
      const double apart = angle_between(a.dir, b.dir);
      if (apart >= spacing || a.state == BoatState::kBeached || b.state == BoatState::kBeached) {
        continue;
      }
      // The one at anchor gives way to the one under way; two alike share it.
      double away[3];
      if (!tangent_towards(a.dir, b.dir, away)) {
        double e2[3];
        tangent_basis(a.dir, away, e2);
      }
      const double push = (spacing - apart) * 0.5;
      const bool a_moves = !sailing(a) || sailing(b);
      const bool b_moves = !sailing(b) || sailing(a);
      const auto shove = [&](Boat& boat, const double heading[3], double angle) {
        double target[3];
        rotate_along(boat.dir, heading, angle, target);
        const std::int32_t node = grid_->locate(target, boat.node);
        SurfacePoint water;
        if (node >= 0 && grid_->afloat(target, node, kRouteSupport, water)) {
          boat.dir[0] = target[0];
          boat.dir[1] = target[1];
          boat.dir[2] = target[2];
          boat.node = node;
        }
      };
      if (a_moves) {
        const double back[3] = {-away[0], -away[1], -away[2]};
        shove(a, back, push);
      }
      if (b_moves) {
        double onward[3];
        if (tangent_towards(b.dir, a.dir, onward)) {
          const double from_a[3] = {-onward[0], -onward[1], -onward[2]};
          shove(b, from_a, push);
        }
      }
    }
  }
}

void BoatSet::sink(std::int32_t id) {
  const Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (followers_->events() != nullptr) {
    // Everyone aboard drowns: a death each, as the fight reports one.
    for (const Passenger& passenger : boat.passengers) {
      StepEvent event = make_event(EventType::kDeath, boat.tribe, boat.dir);
      event.source_tribe = static_cast<float>(boat.struck_by);
      event.kind = static_cast<float>(DamageKind::kSpell);
      event.role = static_cast<float>(passenger.role);
      followers_->events()->add(event);
    }
    StepEvent event = make_event(EventType::kBoatSunk, boat.tribe, boat.dir);
    event.kind = static_cast<float>(Vehicle::kBoat);
    event.source_tribe = static_cast<float>(boat.struck_by);
    event.value = static_cast<float>(boat.passengers.size());
    followers_->events()->add(event);
  }
  boats_.erase(boats_.begin() + id);
  followers_->boat_removed(id);
}

void BoatSet::step(double dt_seconds) {
  if (grid_ == nullptr || followers_ == nullptr || !grid_->ready() || !(dt_seconds > 0.0)) {
    return;
  }
  bool changed = false;
  for (std::int32_t id = count() - 1; id >= 0; --id) {
    if (boats_[static_cast<std::size_t>(id)].health <= 0.0) {
      sink(id);
      changed = true;
    }
  }
  for (std::int32_t id = 0; id < count(); ++id) {
    Boat& boat = boats_[static_cast<std::size_t>(id)];
    if (boat.state == BoatState::kSailing || boat.state == BoatState::kLanding) {
      sail(boat, dt_seconds);
    }
    float_or_beach(id);
    if (boat.state == BoatState::kBeached || sailing(boat)) {
      continue;
    }
    // Arrived, or hove to.
    if (boat.state == BoatState::kLanding) {
      double at[3];
      std::int32_t dock_node = -1;
      if (boat.landing >= 0) {
        node_dir(*grid_, boat.landing, at);
        if (angle_between(at, boat.dir) * grid_->planet_radius() <= kDockReach) {
          dock_node = boat.landing;
        }
      }
      boat.state = BoatState::kMoored;
      boat.landing = -1;
      if (dock_node < 0) {
        dock_node = dock(id);
      }
      disembark(id, dock_node, boat.ashore);
    } else if (boat.state == BoatState::kSailing) {
      boat.state = BoatState::kMoored;
    }
  }
  separate();
  board_arrivals();
  if (changed || count() > 0) {
    refresh_instances();
  }
}

bool BoatSet::route(std::int32_t id, std::vector<NavPoint>& out) const {
  out.clear();
  if (id < 0 || id >= count()) {
    return false;
  }
  const Boat& boat = boats_[static_cast<std::size_t>(id)];
  if (sailing(boat)) {
    out.assign(boat.path.begin() + static_cast<std::ptrdiff_t>(boat.path_index), boat.path.end());
  }
  return true;
}

void BoatSet::pose(const Boat& boat, float out[6]) const {
  const double r = grid_ != nullptr ? grid_->planet_radius() : 1.0;
  out[0] = static_cast<float>(boat.dir[0] * r);
  out[1] = static_cast<float>(boat.dir[1] * r);
  out[2] = static_cast<float>(boat.dir[2] * r);
  out[3] = static_cast<float>(boat.heading[0]);
  out[4] = static_cast<float>(boat.heading[1]);
  out[5] = static_cast<float>(boat.heading[2]);
}

void BoatSet::mark_step() {
  for (Boat& boat : boats_) {
    pose(boat, boat.drawn);
    boat.placed = false;
  }
}

void BoatSet::refresh_instances() {
  const std::size_t needed = boats_.size() * static_cast<std::size_t>(kBoatInstanceFloats);
  if (instances_.size() != needed) {
    instances_.resize(needed);
  }
  for (std::size_t i = 0; i < boats_.size(); ++i) {
    const Boat& boat = boats_[i];
    float* out = &instances_[i * static_cast<std::size_t>(kBoatInstanceFloats)];
    pose(boat, out);
    out[6] = static_cast<float>(boat.tribe);
    out[7] = static_cast<float>(static_cast<std::int32_t>(boat.state));
    float* prev = out + kInstancePrevOffset;
    const float* from = boat.placed ? out : boat.drawn;
    for (int k = 0; k < 6; ++k) {
      prev[k] = from[k];
    }
    out[14] = static_cast<float>(boat.passengers.size());
    out[15] = static_cast<float>(boat.health / kBoatHealth);
  }
}

}  // namespace inkulous

// Taking someone on: an idle fighter's eye for an enemy, the chase and its
// leash, answering a blow, the attack-move, a preacher's channel and the
// change of tribe it ends in. The blows themselves are in follower_combat.cpp.
//
// Everything here is decided on the fixed step from the fight's own index,
// built after everyone has moved, and visits followers in id order; a choice
// between two is always the nearer, then the lower id. Nothing reads the
// clock or chance.

#include <algorithm>
#include <cmath>

#include "1inkulous/followers.hpp"
#include "follower_internal.hpp"

namespace inkulous {

namespace {

// Closer than this to its post or its march, a fighter is there already.
constexpr double kAtPost = kFollowerSpacing * 2.0;

void copy3(const double from[3], double to[3]) {
  to[0] = from[0];
  to[1] = from[1];
  to[2] = from[2];
}

}  // namespace

bool FollowerSet::enemy_of(const Follower& self, std::int32_t other) const {
  if (other < 0 || other >= count()) {
    return false;
  }
  const Follower& them = followers_[static_cast<std::size_t>(other)];
  if (them.tribe == self.tribe || them.health <= 0.0) {
    return false;
  }
  if (role_stats(self.role).convert_seconds > 0.0) {
    // A preacher talks to braves and warriors; a shaman will not listen, and
    // nor will another preacher or a firewarrior.
    return !them.shaman && (them.role == Role::kBrave || them.role == Role::kWarrior);
  }
  return true;
}

void FollowerSet::disengage(Follower& follower) {
  follower.target = -1;
  follower.has_post = false;
  follower.returning = false;
  follower.attack_move = false;
  follower.chase_wait = 0.0;
  follower.channel_target = -1;
  follower.channel = 0.0;
}

void FollowerSet::stand_down(Follower& follower) {
  follower.target = -1;
  follower.chase_wait = 0.0;
  const double radius = grid_->planet_radius();
  if (follower.attack_move) {
    // On with the march, from wherever the fight left it.
    follower.has_post = false;
    const bool arrived = angle_between(follower.dir, follower.march.dir) * radius <= kAtPost;
    if (arrived || !route_to(follower, follower.march)) {
      follower.attack_move = false;
      stop(follower);
    }
    return;
  }
  if (!follower.has_post) {
    return;
  }
  follower.has_post = false;
  if (angle_between(follower.dir, follower.post) * radius <= kAtPost) {
    stop(follower);
    return;
  }
  NavPoint post;
  copy3(follower.post, post.dir);
  post.node = grid_->nearest_walkable_node(post.dir[0], post.dir[1], post.dir[2]);
  follower.settle_radius = kAtPost;
  follower.repaths = 0;
  follower.stalls = 0;
  if (post.node >= 0 && route_to(follower, post)) {
    follower.returning = true;
  } else {
    stop(follower);
  }
}

void FollowerSet::engage(double dt_seconds) {
  const double radius = grid_->planet_radius();
  const std::int32_t total = count();
  for (std::int32_t id = 0; id < total; ++id) {
    Follower& self = followers_[static_cast<std::size_t>(id)];
    const RoleStats& stats = role_stats(self.role);
    // Whoever struck it since the last pass: answered now or not at all.
    const std::int32_t attacker = self.attacker;
    self.attacker = -1;

    if (self.shaman || !(stats.aggro > 0.0) || self.health <= 0.0 || fallen(self.tribe)) {
      self.target = -1;
      self.has_post = false;
      self.returning = false;
      self.attack_move = false;
      continue;
    }
    // Walking back to its post after a chase: nobody is taken on until it is
    // there, or it would be pulled straight back out on the same leash.
    if (self.returning) {
      if (walking(self)) {
        continue;
      }
      self.returning = false;
    }
    // Bound for a hut (a guard tower) or a boat: that is its own order.
    if (self.hut >= 0 || self.tree >= 0 || self.passage == Passage::kEmbarking) {
      continue;
    }
    if (self.target >= 0 && !enemy_of(self, self.target)) {
      self.target = -1;
    }
    // On a plain move: it walks on past.
    if (self.target < 0 && walking(self) && !self.attack_move && !self.has_post) {
      continue;
    }

    if (self.target < 0) {
      // Whoever struck it, however far; else the nearest in its aggro.
      std::int32_t pick = enemy_of(self, attacker) ? attacker : -1;
      if (pick < 0) {
        double nearest = 0.0;
        for_each_near(id, stats.aggro, [&](std::int32_t other, const double*, double distance) {
          if (!enemy_of(self, other)) {
            return;
          }
          if (pick < 0 || distance < nearest || (distance == nearest && other < pick)) {
            pick = other;
            nearest = distance;
          }
        });
      }
      if (pick >= 0) {
        self.target = pick;
        self.chase_wait = 0.0;
        if (!self.has_post) {
          copy3(self.dir, self.post);
          self.has_post = true;
        }
      }
    }
    if (self.target < 0) {
      // The fight is over: back to the post, or on with the march.
      if (self.has_post) {
        stand_down(self);
      } else if (self.attack_move && !walking(self)) {
        self.attack_move = false;
      }
      continue;
    }

    // The leash: past it, the chase is given up.
    if (angle_between(self.post, self.dir) * radius > kEngageLeash) {
      stand_down(self);
      continue;
    }
    const Follower& them = followers_[static_cast<std::size_t>(self.target)];
    const double gap = angle_between(self.dir, them.dir) * radius;
    if (gap <= stats.reach * kEngageHold) {
      // In reach: stand and fight.
      if (walking(self)) {
        stop(self);
      }
      self.chase_wait = 0.0;
      continue;
    }
    self.chase_wait -= dt_seconds;
    if (walking(self) && self.chase_wait > 1e-9) {
      continue;
    }
    // After it, to where it is now.
    NavPoint goal;
    copy3(them.dir, goal.dir);
    goal.node = them.node >= 0 && grid_->walkable(them.node)
                    ? them.node
                    : grid_->nearest_walkable_node(them.dir[0], them.dir[1], them.dir[2]);
    self.settle_radius = kAtPost;
    self.repaths = 0;
    self.stalls = 0;
    self.occupancy_repathed = false;
    self.blocked_steps = 0;
    self.chase_wait = kChaseRepath;
    if (goal.node < 0 || !route_to(self, goal)) {
      stand_down(self);
    }
  }
}

void FollowerSet::preach(double dt_seconds) {
  conversions_.clear();
  const double radius = grid_->planet_radius();
  const std::int32_t total = count();
  for (std::int32_t id = 0; id < total; ++id) {
    Follower& self = followers_[static_cast<std::size_t>(id)];
    const RoleStats& stats = role_stats(self.role);
    if (!(stats.convert_seconds > 0.0)) {
      continue;
    }
    // Only standing still, and only while the tribe stands: a preacher walking
    // on an order, or whose shaman is down, has stopped talking.
    if (self.health <= 0.0 || self.shaman || fallen(self.tribe) || walking(self)) {
      self.channel_target = -1;
      self.channel = 0.0;
      continue;
    }
    if (self.channel_target >= 0) {
      const bool keep =
          enemy_of(self, self.channel_target) &&
          angle_between(self.dir, followers_[static_cast<std::size_t>(self.channel_target)].dir) *
                  radius <=
              stats.reach;
      if (!keep) {
        self.channel_target = -1;
        self.channel = 0.0;
      }
    }
    if (self.channel_target < 0) {
      std::int32_t pick = -1;
      double nearest = 0.0;
      for_each_near(id, stats.reach, [&](std::int32_t other, const double*, double distance) {
        if (!enemy_of(self, other)) {
          return;
        }
        if (pick < 0 || distance < nearest || (distance == nearest && other < pick)) {
          pick = other;
          nearest = distance;
        }
      });
      if (pick < 0) {
        continue;
      }
      self.channel_target = pick;
      self.channel = 0.0;
    }
    self.channel += dt_seconds;
    if (self.channel >= stats.convert_seconds) {
      conversions_.emplace_back(id, self.channel_target);
    }
  }
}

bool FollowerSet::convert(std::int32_t id, std::int32_t tribe) {
  if (id < 0 || id >= count() || !valid_tribe(tribe)) {
    return false;
  }
  Follower& follower = followers_[static_cast<std::size_t>(id)];
  if (follower.shaman) {
    return false;
  }
  follower.tribe = tribe;
  follower.selected = false;
  follower.hut = -1;
  follower.tree = -1;
  follower.boat = -1;
  follower.passage = Passage::kNone;
  follower.attacker = -1;
  disengage(follower);
  stop(follower);
  refresh_instances();
  return true;
}

void FollowerSet::forget(std::int32_t id) {
  const auto shift = [id](std::int32_t& other) {
    if (other == id) {
      other = -1;
    } else if (other > id) {
      other -= 1;
    }
  };
  for (Follower& follower : followers_) {
    shift(follower.target);
    shift(follower.attacker);
    if (follower.channel_target == id) {
      follower.channel = 0.0;
    }
    shift(follower.channel_target);
  }
}

std::int32_t FollowerSet::order_attack_selected(double x, double y, double z) {
  std::vector<std::int32_t> ids;
  for (std::int32_t id = 0; id < count(); ++id) {
    if (followers_[static_cast<std::size_t>(id)].selected) {
      ids.push_back(id);
    }
  }
  return order_attack(ids, x, y, z);
}

std::int32_t FollowerSet::order_attack(const std::vector<std::int32_t>& ids,
                                       double x,
                                       double y,
                                       double z) {
  return order_walk(ids, x, y, z, true);
}

std::int32_t FollowerSet::order_move(const std::vector<std::int32_t>& ids,
                                     double x,
                                     double y,
                                     double z) {
  return order_walk(ids, x, y, z, false);
}

}  // namespace inkulous

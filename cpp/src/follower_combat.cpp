// Health and the fight: warriors wear down the nearest enemy in reach on the
// fixed step, firewarriors shoot the nearest in theirs, preachers talk the
// nearest round. Braves never fight. Who chases whom is follower_engage.cpp.

#include "1inkulous/followers.hpp"

#include <algorithm>
#include <cmath>

#include "follower_internal.hpp"

namespace inkulous {

void FollowerSet::set_health(std::int32_t id, double health) {
  if (id < 0 || id >= count() || !std::isfinite(health)) {
    return;
  }
  Follower& follower = followers_[static_cast<std::size_t>(id)];
  follower.health = health < 0.0 ? 0.0 : (health > kFollowerHealth ? kFollowerHealth : health);
  follower.fatal_damage = Damage{};
}

void FollowerSet::fight(double dt_seconds) {
  // Struck all at once: everyone picks a target from where the step left
  // them, then the blows land, so who is handled first does not decide who
  // lives. Two warriors on one enemy take it down twice as fast.
  const std::int32_t total = count();
  blows_.clear();
  for (std::int32_t id = 0; id < total; ++id) {
    Follower& self = followers_[static_cast<std::size_t>(id)];
    const RoleStats& stats = role_stats(self.role);
    if (self.health <= 0.0) {
      continue;
    }
    const bool strikes = stats.damage_per_second > 0.0;
    const bool shoots = stats.shot_damage > 0.0;
    if (!strikes && !shoots) {
      continue;
    }
    if (shoots && self.shot_wait > 0.0) {
      self.shot_wait = std::max(0.0, self.shot_wait - dt_seconds);
      continue;
    }
    std::int32_t target = -1;
    double nearest = 0.0;
    for_each_near(id, stats.reach, [&](std::int32_t other, const double*, double distance) {
      const Follower& them = followers_[static_cast<std::size_t>(other)];
      if (them.tribe == self.tribe || them.health <= 0.0) {
        return;
      }
      if (target < 0 || distance < nearest || (distance == nearest && other < target)) {
        target = other;
        nearest = distance;
      }
    });
    if (target < 0) {
      continue;
    }
    if (strikes) {
      blows_.push_back(
          {target, self.tribe, id, DamageKind::kMelee, stats.damage_per_second * dt_seconds});
    }
    if (shoots) {
      // A bolt: the hit lands now, and the renderer draws the flight.
      blows_.push_back({target, self.tribe, id, DamageKind::kRanged, stats.shot_damage});
      self.shot_wait = stats.shot_seconds;
      if (events_ != nullptr) {
        const Follower& them = followers_[static_cast<std::size_t>(target)];
        StepEvent event = make_event(EventType::kBolt, them.tribe, them.dir);
        event.source_tribe = static_cast<float>(self.tribe);
        event.source_id = static_cast<float>(id);
        event.kind = static_cast<float>(DamageKind::kRanged);
        event.role = static_cast<float>(self.role);
        event.amount = static_cast<float>(stats.shot_damage);
        set_origin(event, self.dir);
        events_->add(event);
      }
    }
  }
  // Preachers talk on before the blows land, so one struck this step loses
  // what it had said, however close it was to done.
  preach(dt_seconds);
  apply_damage(blows_);

  // Whoever has been talked round goes over, the lowest preacher first: a
  // listener two preachers finished on at once joins the first.
  bool converted = false;
  for (const auto& [preacher, listener] : conversions_) {
    Follower& voice = followers_[static_cast<std::size_t>(preacher)];
    if (voice.health <= 0.0 || voice.channel_target != listener) {
      continue;
    }
    voice.channel_target = -1;
    voice.channel = 0.0;
    const Follower& them = followers_[static_cast<std::size_t>(listener)];
    if (them.health <= 0.0 || them.tribe == voice.tribe) {
      continue;
    }
    const std::int32_t left = them.tribe;
    convert(listener, voice.tribe);
    converted = true;
    if (events_ != nullptr) {
      StepEvent event = make_event(EventType::kConverted, left, them.dir);
      event.source_tribe = static_cast<float>(voice.tribe);
      event.source_id = static_cast<float>(preacher);
      event.role = static_cast<float>(them.role);
      set_origin(event, voice.dir);
      events_->add(event);
    }
  }
  // Nobody stays on the trail of someone who is now a friend.
  if (converted) {
    for (Follower& follower : followers_) {
      if (follower.target >= 0 &&
          followers_[static_cast<std::size_t>(follower.target)].tribe == follower.tribe) {
        follower.target = -1;
      }
    }
  }

  // The fallen leave the set, from the top so the ids still to visit hold.
  // A shaman among them takes her tribe out of the match.
  bool removed = false;
  std::array<bool, kMaxTribes> shaman_fell{};
  for (std::int32_t id = count() - 1; id >= 0; --id) {
    const Follower& dead = followers_[static_cast<std::size_t>(id)];
    if (dead.health <= 0.0) {
      if (events_ != nullptr) {
        StepEvent event = make_event(EventType::kDeath, dead.tribe, dead.dir);
        const Damage& cause = dead.fatal_damage;
        event.source_tribe = static_cast<float>(cause.source_tribe);
        event.source_id = static_cast<float>(cause.source_id);
        event.kind = cause.target < 0 ? -1.0f : static_cast<float>(cause.kind);
        event.role = static_cast<float>(dead.role);
        event.shaman = dead.shaman ? 1.0f : 0.0f;
        events_->add(event);
      }
      if (dead.shaman && valid_tribe(dead.tribe)) {
        shaman_fell[static_cast<std::size_t>(dead.tribe)] = true;
      }
      followers_.erase(followers_.begin() + id);
      forget(id);
      removed = true;
    }
  }
  for (std::int32_t tribe = 0; tribe < kMaxTribes; ++tribe) {
    if (!shaman_fell[static_cast<std::size_t>(tribe)]) {
      continue;
    }
    fallen_[static_cast<std::size_t>(tribe)] = true;
    // Her people put down what they were doing: no route, no hut, no tree,
    // and out of the player's selection.
    for (Follower& follower : followers_) {
      if (follower.tribe == tribe) {
        follower.selected = false;
        follower.hut = -1;
        follower.tree = -1;
        follower.boat = -1;
        follower.passage = Passage::kNone;
        disengage(follower);
        stop(follower);
      }
    }
  }
  if (removed || converted) {
    refresh_instances();
  }
}

void FollowerSet::apply_damage(const std::vector<Damage>& damage) {
  const std::int32_t total = count();
  damage_scratch_.assign(static_cast<std::size_t>(total), 0.0);
  if (damage.empty()) {
    return;
  }
  for (const Damage& blow : damage) {
    if (blow.target < 0 || blow.target >= total || !(blow.amount > 0.0) ||
        !std::isfinite(blow.amount)) {
      continue;
    }
    const auto target = static_cast<std::size_t>(blow.target);
    const double before = damage_scratch_[target];
    damage_scratch_[target] += blow.amount;
    Follower& victim = followers_[target];
    if (victim.health > before && victim.health <= damage_scratch_[target]) {
      victim.fatal_damage = blow;
    }
    // Answered on the next pass: the first enemy who struck it, in the order
    // the blows came.
    if (victim.attacker < 0 && blow.source_id >= 0 && blow.source_id < total &&
        blow.source_tribe != victim.tribe) {
      victim.attacker = blow.source_id;
    }
    // A preacher struck loses its listener and starts again.
    victim.channel_target = -1;
    victim.channel = 0.0;
  }
  for (std::int32_t id = 0; id < total; ++id) {
    followers_[static_cast<std::size_t>(id)].health -=
        damage_scratch_[static_cast<std::size_t>(id)];
  }
}

}  // namespace inkulous

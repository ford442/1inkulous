#include "1inkulous/visibility.hpp"

#include <algorithm>
#include <cmath>

#include "1inkulous/catalog.gen.hpp"

namespace inkulous {

void Visibility::step(std::int64_t step_count) {
  if (!computed_ || step_count % kVisionSteps == 0) {
    update();
  }
}

void Visibility::update() {
  if (grid_ == nullptr || followers_ == nullptr || huts_ == nullptr || !grid_->ready()) {
    return;
  }
  const std::int32_t nodes = grid_->node_count();
  const auto words = static_cast<std::size_t>((nodes + 31) / 32);
  if (nodes != nodes_) {
    nodes_ = nodes;
    for (Bits& bits : explored_) {
      bits.assign(words, 0);
    }
  }
  widest_.assign(static_cast<std::size_t>(nodes), 0.0F);

  for (std::int32_t tribe = 0; tribe < kMaxTribes; ++tribe) {
    centres_.clear();
    for (std::int32_t f = 0; f < followers_->count(); ++f) {
      if (followers_->tribe(f) == tribe && followers_->health(f) > 0.0) {
        const double sight = followers_->is_shaman(f)
                                 ? kShamanSight
                                 : kRoleStats[static_cast<std::size_t>(followers_->role(f))].sight;
        add_source(followers_->direction(f), sight);
      }
    }
    for (std::int32_t h = 0; h < huts_->count(); ++h) {
      if (huts_->tribe(h) == tribe) {
        add_source(huts_->direction(h), kHutRules[static_cast<std::size_t>(huts_->kind(h))].sight);
      }
    }
    if (boats_ != nullptr) {
      for (std::int32_t b = 0; b < boats_->count(); ++b) {
        if (boats_->tribe(b) == tribe) {
          add_source(boats_->direction(b),
                     kVehicleRules[static_cast<std::size_t>(Vehicle::kBoat)].sight);
        }
      }
    }

    const auto t = static_cast<std::size_t>(tribe);
    visible_[t].assign(words, 0);
    flood(visible_[t]);
    for (std::size_t w = 0; w < words; ++w) {
      explored_[t][w] |= visible_[t][w];
    }
    paint(tribe);
  }
  computed_ = true;
  ++revision_;
}

void Visibility::add_source(const double dir[3], double sight) {
  const std::int32_t node = grid_->nearest_node(dir[0], dir[1], dir[2]);
  if (node < 0 || !(sight > 0.0)) {
    return;
  }
  // A crowd on one node looks once, as far as the best of them can see.
  float& widest = widest_[static_cast<std::size_t>(node)];
  if (widest == 0.0F) {
    centres_.push_back(node);
  }
  widest = std::max(widest, static_cast<float>(sight));
}

void Visibility::flood(Bits& seen) {
  const auto nodes = static_cast<std::size_t>(nodes_);
  if (stamp_.size() != nodes) {
    stamp_.assign(nodes, 0);
    generation_ = 0;
  }
  const std::int32_t* offsets = grid_->neighbor_offsets();
  const std::int32_t* neighbors = grid_->neighbors();
  for (const std::int32_t centre : centres_) {
    if (++generation_ == 0) {
      std::fill(stamp_.begin(), stamp_.end(), 0);
      generation_ = 1;
    }
    float& widest = widest_[static_cast<std::size_t>(centre)];
    const double limit = std::cos(static_cast<double>(widest) / grid_->planet_radius());
    widest = 0.0F;  // left clear for the next tribe
    const float* c = grid_->direction(centre);
    queue_.clear();
    queue_.push_back(centre);
    stamp_[static_cast<std::size_t>(centre)] = generation_;
    for (std::size_t head = 0; head < queue_.size(); ++head) {
      const std::int32_t node = queue_[head];
      const auto at = static_cast<std::size_t>(node);
      seen[at / 32] |= 1u << (at % 32);
      for (std::int32_t link = offsets[node]; link < offsets[node + 1]; ++link) {
        const std::int32_t next = neighbors[link];
        if (stamp_[static_cast<std::size_t>(next)] == generation_) {
          continue;
        }
        stamp_[static_cast<std::size_t>(next)] = generation_;
        const float* d = grid_->direction(next);
        const double cosine = static_cast<double>(c[0]) * d[0] + static_cast<double>(c[1]) * d[1] +
                              static_cast<double>(c[2]) * d[2];
        if (cosine >= limit) {
          queue_.push_back(next);
        }
      }
    }
  }
}

void Visibility::paint(std::int32_t tribe) {
  const auto t = static_cast<std::size_t>(tribe);
  std::vector<std::uint8_t>& view = views_[t];
  view.resize(static_cast<std::size_t>(nodes_));
  for (std::int32_t node = 0; node < nodes_; ++node) {
    view[static_cast<std::size_t>(node)] = test(visible_[t], node)    ? kViewVisible
                                           : test(explored_[t], node) ? kViewExplored
                                                                      : kViewUnexplored;
  }
}

bool Visibility::visible(std::int32_t tribe, std::int32_t node) const {
  if (!computed_ || !valid_tribe(tribe)) {
    return true;
  }
  return in_graph(node) && test(visible_[static_cast<std::size_t>(tribe)], node);
}

bool Visibility::explored(std::int32_t tribe, std::int32_t node) const {
  if (!computed_ || !valid_tribe(tribe)) {
    return true;
  }
  return in_graph(node) && test(explored_[static_cast<std::size_t>(tribe)], node);
}

bool Visibility::sees(std::int32_t tribe, const double dir[3]) const {
  if (!computed_ || !valid_tribe(tribe)) {
    return true;
  }
  return visible(tribe, grid_->nearest_node(dir[0], dir[1], dir[2]));
}

bool Visibility::knows(std::int32_t tribe, const double dir[3]) const {
  if (!computed_ || !valid_tribe(tribe)) {
    return true;
  }
  return explored(tribe, grid_->nearest_node(dir[0], dir[1], dir[2]));
}

const std::uint8_t* Visibility::view(std::int32_t tribe) {
  if (!valid_tribe(tribe) || grid_ == nullptr || !grid_->ready()) {
    return nullptr;
  }
  std::vector<std::uint8_t>& view = views_[static_cast<std::size_t>(tribe)];
  if (!computed_) {
    view.assign(static_cast<std::size_t>(grid_->node_count()), kViewVisible);
  }
  return view.data();
}

void Visibility::clear() {
  computed_ = false;
  nodes_ = 0;
  for (std::size_t t = 0; t < visible_.size(); ++t) {
    visible_[t].clear();
    explored_[t].clear();
    // Sized again by the next view() or update(): the graph may be another.
    views_[t].clear();
  }
  ++revision_;
}

}  // namespace inkulous

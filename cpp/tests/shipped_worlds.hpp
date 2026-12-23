#pragma once

// The worlds in public/worlds/, laid out natively.
//
// src/world/build.ts is the one that decides exactly how a scenario becomes a
// world, and the Node tests hold it to that. This is a plainer builder for
// tests that want the shipped worlds' ground, tribes, huts, forests and rules
// under the sanitizers: same files, same generator, same planet size, homes
// picked more simply. Every tribe goes to the AI, with a mind that wants a
// little of everything, so a match exercises all of the core.

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <fstream>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include <doctest/doctest.h>

#include "support.hpp"

namespace testing_support {

// Just enough JSON for our own files: no escapes beyond \" and no surrogates.
struct Json {
  enum class Kind { kNull, kBool, kNumber, kString, kArray, kObject };
  Kind kind = Kind::kNull;
  double number = 0.0;
  std::string text;
  std::vector<Json> items;
  std::map<std::string, Json> fields;

  const Json* find(const std::string& key) const {
    const auto at = fields.find(key);
    return at == fields.end() ? nullptr : &at->second;
  }
  double number_or(const std::string& key, double fallback) const {
    const Json* at = find(key);
    return at != nullptr && at->kind == Kind::kNumber ? at->number : fallback;
  }
  std::string text_or(const std::string& key, const std::string& fallback) const {
    const Json* at = find(key);
    return at != nullptr && at->kind == Kind::kString ? at->text : fallback;
  }
};

class JsonParser {
 public:
  explicit JsonParser(const std::string& source) : at_(source.c_str()) {}

  Json parse() {
    Json out;
    skip();
    if (*at_ == '{') {
      out.kind = Json::Kind::kObject;
      for (++at_, skip(); *at_ != '}'; skip()) {
        const std::string key = string();
        expect(':');
        out.fields[key] = parse();
        comma('}');
      }
      ++at_;
    } else if (*at_ == '[') {
      out.kind = Json::Kind::kArray;
      for (++at_, skip(); *at_ != ']'; skip()) {
        out.items.push_back(parse());
        comma(']');
      }
      ++at_;
    } else if (*at_ == '"') {
      out.kind = Json::Kind::kString;
      out.text = string();
    } else if (std::isalpha(static_cast<unsigned char>(*at_)) != 0) {
      out.kind = *at_ == 'n' ? Json::Kind::kNull : Json::Kind::kBool;
      out.number = *at_ == 't' ? 1.0 : 0.0;
      while (std::isalpha(static_cast<unsigned char>(*at_)) != 0) ++at_;
    } else {
      out.kind = Json::Kind::kNumber;
      char* end = nullptr;
      out.number = std::strtod(at_, &end);
      REQUIRE(end != at_);
      at_ = end;
    }
    return out;
  }

 private:
  void skip() {
    while (std::isspace(static_cast<unsigned char>(*at_)) != 0) ++at_;
  }
  void expect(char wanted) {
    skip();
    REQUIRE(*at_ == wanted);
    ++at_;
  }
  void comma(char close) {
    skip();
    if (*at_ != close) expect(',');
  }
  std::string string() {
    expect('"');
    std::string out;
    while (*at_ != '"') {
      REQUIRE(*at_ != '\0');
      if (*at_ == '\\') ++at_;
      out += *at_++;
    }
    ++at_;
    return out;
  }

  const char* at_;
};

inline Json read_json(const std::string& path) {
  std::ifstream file(path);
  REQUIRE_MESSAGE(file.good(), path);
  std::stringstream text;
  text << file.rdbuf();
  const std::string source = text.str();
  return JsonParser(source).parse();
}

// The ids in public/worlds/index.json, in order.
inline std::vector<std::string> shipped_world_ids() {
  const Json index = read_json(std::string(SHIPPED_WORLDS_DIR) + "/index.json");
  const Json* campaign = index.find("campaign");
  REQUIRE(campaign != nullptr);
  const Json* worlds = campaign->find("worlds");
  REQUIRE(worlds != nullptr);
  std::vector<std::string> ids;
  for (const Json& entry : worlds->items) {
    ids.push_back(entry.text_or("id", ""));
  }
  REQUIRE_FALSE(ids.empty());
  return ids;
}

// The first dry spot, walking the nodes, that takes a dwelling once levelled
// and is `apart` from every home before it: less each time round if none is.
inline Vec3 pick_home(World& world, const std::vector<Vec3>& taken, double apart) {
  auto& nav = world.sim.nav();
  for (; apart > 0.05; apart *= 0.75) {
    for (std::int32_t node = 0; node < nav.node_count(); ++node) {
      const float* d = nav.direction(node);
      const Vec3 at = normalized({d[0], d[1], d[2]});
      const auto site =
          world.sim.huts().check_site(at[0], at[1], at[2], inkulous::HutKind::kDwelling, -1);
      if (site != inkulous::HutSite::kOk && site != inkulous::HutSite::kUneven) continue;
      if (std::all_of(taken.begin(), taken.end(),
                      [&](const Vec3& home) { return angle(at, home) >= apart; })) {
        return at;
      }
    }
  }
  FAIL("no home on this world");
  return {};
}

inline std::unique_ptr<World> shipped_world(const std::string& id) {
  using inkulous::HutKind;
  const Json scenario = read_json(std::string(SHIPPED_WORLDS_DIR) + "/" + id + ".json");
  const Json& planet = *scenario.find("planet");
  const Json& ground = *planet.find("terrain");
  REQUIRE(ground.text_or("kind", "") == "generated");

  auto world = std::make_unique<World>(static_cast<int>(planet.number_or("resolution", 24)));
  auto& sim = world->sim;
  const auto seed = static_cast<std::uint32_t>(scenario.number_or("seed", 1));
  sim.seed_match(seed);
  inkulous::WorldGenParams params;
  params.seed = static_cast<std::uint32_t>(ground.number_or("seed", params.seed));
  params.land = ground.number_or("land", params.land);
  params.relief = ground.number_or("relief", params.relief);
  params.ridges = ground.number_or("ridges", params.ridges);
  params.peak = ground.number_or("peak", params.peak);
  params.warp = ground.number_or("warp", params.warp);
  params.smoothing = static_cast<std::int32_t>(ground.number_or("smoothing", params.smoothing));
  params.continents = static_cast<std::int32_t>(ground.number_or("continents", params.continents));
  params.continent_size = ground.number_or("continentSize", params.continent_size);
  params.continent_weight = ground.number_or("continentWeight", params.continent_weight);
  REQUIRE(sim.terrain().generate(params) > 0);

  const Json* rules = scenario.find("rules");
  const Json* placement = rules != nullptr ? rules->find("placement") : nullptr;
  const double apart = placement != nullptr ? placement->number_or("apart", 1.0) : 1.0;
  std::vector<Vec3> homes;
  const auto& tribes = scenario.find("tribes")->items;
  for (std::size_t i = 0; i < tribes.size(); ++i) homes.push_back(pick_home(*world, homes, apart));

  const auto level = [&](const Vec3& at) {
    sim.terrain().flatten(at.data(), 0.25, sim.terrain().height_at(at.data()), 1.0);
  };
  for (std::size_t i = 0; i < tribes.size(); ++i) {
    const auto tribe = static_cast<std::int32_t>(tribes[i].number_or("tribe", 0));
    const Vec3& home = homes[i];
    const Vec3 along = normalized({home[1], -home[0], 0.1});
    level(home);
    sim.stores().set_wood(tribe, 1'000'000);
    if (tribes[i].find("huts") != nullptr) {
      sim.huts().place(home[0], home[1], home[2], along[0], along[1], along[2], tribe,
                       HutKind::kDwelling);
    }
    sim.stores().set_wood(tribe, 60);
  }
  const Json* trees = scenario.find("trees");
  if (trees != nullptr) {
    sim.trees().spawn(static_cast<std::int32_t>(trees->number_or("scatter", 0)), sim.random());
  }
  if (rules != nullptr) {
    sim.shamans().set_reincarnation_steps(
        static_cast<std::int32_t>(rules->number_or("reincarnationSteps", 0)));
  }
  for (std::size_t i = 0; i < tribes.size(); ++i) {
    const auto tribe = static_cast<std::int32_t>(tribes[i].number_or("tribe", 0));
    const Vec3& home = homes[i];
    REQUIRE(sim.shamans().spawn(home[0], home[1], home[2], tribe) >= 0);
    const auto people = static_cast<int>(tribes[i].number_or("braves", 0));
    for (int n = 0; n < people; ++n) {
      const std::int32_t brave = sim.followers().spawn(home[0], home[1], home[2], tribe);
      if (n % 4 == 1) sim.followers().set_role(brave, inkulous::Role::kWarrior);
    }
    sim.shamans().set_mana(tribe, 200.0);
    inkulous::AiPersonality mind;
    mind.think_seconds = 1.0;
    mind.preachers = 2;
    mind.firewarriors = 2;
    mind.towers = 1;
    mind.defend = true;
    sim.ai().configure(tribe, mind);
  }
  sim.seed_match(seed);
  for (const Json& tribe : tribes) {
    REQUIRE(sim.ai().enable(static_cast<std::int32_t>(tribe.number_or("tribe", 0))));
  }
  return world;
}

}  // namespace testing_support

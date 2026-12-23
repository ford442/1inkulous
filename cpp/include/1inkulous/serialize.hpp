#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <type_traits>
#include <vector>

// Snapshots: the whole match as bytes, and back.
//
// Simulation::save_snapshot writes everything state_hash() covers and the
// little it leaves out that a player would notice missing (events waiting for
// the next step, the checkpoints so far); load_snapshot puts it back, on the
// same planet, and the next step does what it would have done. Saves, resumed
// matches and a player rejoining a lockstep match are all this one call pair.
//
// The planet's graph is not in it: it is large, it never changes in a match,
// and whoever loads has already built the same one. A fingerprint of it is,
// so loading onto another planet is refused rather than quietly wrong.
//
// The format is little-endian whatever the machine, every field written on its
// own — no struct is ever copied out, so padding and layout cannot leak in.
// Bytes come from disk and from other players, so nothing read is trusted:
// lengths are checked against what is left before anything is allocated, and
// ids, enums and numbers against what the core can stand to hold.
//
// Adding state to a system: one line in its *_fields function in serialize.cpp
// (saving and loading share it) and one in state_hash.cpp. A field in the hash
// but not in the snapshot fails the hash check as it loads; bump
// kSnapshotFormat whenever the bytes change meaning.

namespace inkulous {

// Bumped whenever the payload's layout changes. Older formats are refused.
constexpr std::uint32_t kSnapshotFormat = 1;
// "1INK", as the four bytes read.
constexpr std::uint32_t kSnapshotMagic = 0x4b4e4931u;
// Magic, format, payload bytes, payload checksum, state hash: a u32 each.
constexpr std::size_t kSnapshotHeaderBytes = 20;

// Why a snapshot was not loaded. Values cross the ABI as ints.
enum class SnapshotError : std::int32_t {
  kOk = 0,
  // There is no committed graph to load onto (or to save).
  kNoGrid = 1,
  // Shorter than it says it is, or than a header.
  kTruncated = 2,
  // Not a snapshot at all.
  kBadMagic = 3,
  // A snapshot of a format this core does not read.
  kBadFormat = 4,
  // The payload is not the one that was written.
  kBadChecksum = 5,
  // Saved on another planet: the graph under it is not this one.
  kWrongPlanet = 6,
  // A value no match can hold: an id out of range, a NaN, an unknown enum.
  kBadValue = 7,
  // Everything read, but the world it makes does not hash to what was saved.
  kHashMismatch = 8,
};

// Writes fields one after another, or only counts them when `out` is null.
class Writer {
 public:
  explicit Writer(std::uint8_t* out) : out_(out) {}

  std::size_t size() const { return size_; }

  void value(std::uint32_t v) { little_endian(v, 4); }
  void value(std::int32_t v) { value(static_cast<std::uint32_t>(v)); }
  void value(std::int64_t v) { little_endian(static_cast<std::uint64_t>(v), 8); }
  void value(bool v) { little_endian(v ? 1u : 0u, 1); }
  void value(double v) {
    std::uint64_t bits = 0;
    std::memcpy(&bits, &v, sizeof bits);
    little_endian(bits, 8);
  }
  void value(float v) {
    std::uint32_t bits = 0;
    std::memcpy(&bits, &v, sizeof bits);
    value(bits);
  }

  // The same calls as the Reader's, which checks what these only write.
  void vec3(const double v[3]) {
    value(v[0]);
    value(v[1]);
    value(v[2]);
  }
  void unit3(const double v[3]) { vec3(v); }
  void id(std::int32_t v, std::int32_t) { value(v); }
  void tally(std::int32_t v) { value(v); }
  template <typename Enum>
  void choice(Enum v, std::int32_t) {
    little_endian(static_cast<std::uint32_t>(v), 1);
  }
  template <typename T>
  void length(const std::vector<T>& list, std::size_t, std::size_t) {
    value(static_cast<std::uint32_t>(list.size()));
  }
  void index(std::size_t v, std::size_t) { value(static_cast<std::uint32_t>(v)); }
  void require(bool) {}

 private:
  void little_endian(std::uint64_t v, int bytes) {
    if (out_ != nullptr) {
      for (int i = 0; i < bytes; ++i) {
        out_[size_ + static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(v >> (8 * i));
      }
    }
    size_ += static_cast<std::size_t>(bytes);
  }

  std::uint8_t* out_;
  std::size_t size_ = 0;
};

// Reads them back. The first thing wrong is remembered and everything after it
// reads as zero, so a load runs straight through and asks once at the end.
class Reader {
 public:
  // `trusted` skips the checks on values, though never those on lengths: for
  // bytes this core has just written itself.
  Reader(const std::uint8_t* data, std::size_t size, bool trusted = false)
      : data_(data), size_(size), trusted_(trusted) {}

  bool ok() const { return error_ == SnapshotError::kOk; }
  SnapshotError error() const { return error_; }
  std::size_t remaining() const { return size_ - at_; }

  void fail(SnapshotError why) {
    if (ok()) {
      error_ = why;
    }
  }
  // A rule a loaded value has to keep.
  void require(bool kept) {
    if (!kept && !trusted_) {
      fail(SnapshotError::kBadValue);
    }
  }

  void value(std::uint32_t& v) { v = static_cast<std::uint32_t>(little_endian(4)); }
  void value(std::int32_t& v) { v = static_cast<std::int32_t>(little_endian(4)); }
  void value(std::int64_t& v) { v = static_cast<std::int64_t>(little_endian(8)); }
  void value(bool& v) {
    const std::uint64_t byte = little_endian(1);
    require(byte <= 1);
    v = byte != 0;
  }
  // Finite, always: nothing in a match is NaN or infinite.
  void value(double& v) {
    const std::uint64_t bits = little_endian(8);
    require((bits & 0x7ff0000000000000u) != 0x7ff0000000000000u);
    std::memcpy(&v, &bits, sizeof v);
  }
  void value(float& v) {
    const auto bits = static_cast<std::uint32_t>(little_endian(4));
    require((bits & 0x7f800000u) != 0x7f800000u);
    std::memcpy(&v, &bits, sizeof v);
  }

  // A direction, or something of its size: small enough that no sum of
  // squares overflows and no grid cell is out of an int's range.
  void vec3(double v[3]) {
    for (int i = 0; i < 3; ++i) {
      value(v[i]);
      require(v[i] >= -1e3 && v[i] <= 1e3);
    }
  }
  // A unit direction.
  void unit3(double v[3]) {
    vec3(v);
    const double square = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    require(square > 0.98 && square < 1.02);
  }
  // An index into something `count` long, or -1 for none.
  void id(std::int32_t& v, std::int32_t count) {
    value(v);
    require(v >= -1 && v < count);
  }
  // Something that only counts up, far from where an int would wrap.
  void tally(std::int32_t& v) {
    value(v);
    require(v >= 0 && v <= (1 << 30));
  }
  // An enum whose values run from 0 to `count` - 1.
  template <typename Enum>
  void choice(Enum& v, std::int32_t count) {
    const auto raw = static_cast<std::int32_t>(little_endian(1));
    require(raw < count);
    v = static_cast<Enum>(raw < count ? raw : 0);
  }
  // Sizes `list` for what follows: at most `most` of them, and no more than
  // could be left in the snapshot at `item_bytes` or more each.
  template <typename T>
  void length(std::vector<T>& list, std::size_t most, std::size_t item_bytes) {
    std::uint32_t count = 0;
    value(count);
    if (count > most) {
      fail(SnapshotError::kBadValue);
    }
    if (count > remaining() / item_bytes) {
      fail(SnapshotError::kTruncated);
    }
    list.clear();
    list.resize(ok() ? count : 0);
  }
  // A place in a list `size` long, or just past its end.
  void index(std::size_t& v, std::size_t size) {
    std::uint32_t raw = 0;
    value(raw);
    require(raw <= size);
    v = raw;
  }

 private:
  std::uint64_t little_endian(int bytes) {
    if (!ok()) {
      return 0;
    }
    if (remaining() < static_cast<std::size_t>(bytes)) {
      fail(SnapshotError::kTruncated);
      return 0;
    }
    std::uint64_t v = 0;
    for (int i = 0; i < bytes; ++i) {
      v |= static_cast<std::uint64_t>(data_[at_ + static_cast<std::size_t>(i)]) << (8 * i);
    }
    at_ += static_cast<std::size_t>(bytes);
    return v;
  }

  const std::uint8_t* data_;
  std::size_t size_;
  std::size_t at_ = 0;
  bool trusted_;
  SnapshotError error_ = SnapshotError::kOk;
};

}  // namespace inkulous

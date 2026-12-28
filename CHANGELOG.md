# Changelog

All notable changes to this project are listed here, in the format of
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[Semantic Versioning](https://semver.org), and each release is tagged `vX.Y.Z`.

## [Unreleased]

### Fixed

- `deploy.py` uploads `index.html`, the worlds and every other file without a
  hash in its name each time. It skipped any file whose size had not changed,
  which left the page loading the previous build.

## [0.1.0] - 2026-12-25

The first numbered version: the game as it stood when this changelog began.

### Added

- `?power=low` asks for the low-power GPU.
- `engines` in `package.json`, naming the supported Node versions.

### Changed

- TypeScript scripts run through `scripts/run-ts.mjs`.

### Removed

- `npm run lint`; use `npm run test:lint`.

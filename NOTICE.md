# Third-party notices

This repository contains both original code and code derived from upstream
open-source projects. The original code is MIT-licensed (see `LICENSE`).

## Aurabot / dsh-aurabot-qq

- Directory: `aurabot-src/`
- License: MIT
- Copyright: Aurabot contributors
- Upstream: https://github.com/accomplish07zrh-eng/dsh-aurabot-qq
- Notes: `aurabot-src/` is included so the deployment can be reproduced
  without guessing which host-plugin version the custom modules target.
  It keeps its own `LICENSE` file.

## dsh-douyin-toolkit / dy-cli

- Referenced by: the Douyin module documentation and deployment notes.
- License: MIT
- Copyright: 2026 SakuraMat0u (original work), 2026 JianHeShui (modifications)
- Not bundled: install it separately and point `DOUYIN_HOME` / `dy-cli` at it.

## douyin-im

- Referenced by: `bridges/dy-im/package.json`
- License: see the package's own license file after `npm install`.
- Not bundled: installed as an npm dependency.

## Bilibili tooling

- Referenced by: `tools/bili-data/` and `modules/bili-study/`
- Python: `bilibili-api-python`, `Pillow`
- Node: `qrcode`
- System: `ffmpeg`, `fonts-wqy-zenhei`
- Not bundled: install separately; see each package's license.

## External services and binaries

NapCat / QQ NT, DeepSeek Harness (DSH), Caddy, Node.js, SQLite, and any model
providers are external dependencies. They are not bundled in this repository
and remain subject to their own licenses and terms of service.

## Persona and assets

`personas/dafeiyu.md` is a sanitized example. The character name and
persona are part of this project's configuration; no real account IDs,
phone numbers, cookies, API keys, chat logs, or memories are included.

## Room and island integration

- The static room scene uses Three.js 0.169.0 (MIT, see tools/home-scene/Three.txt)
  and Kenney Furniture Kit 2.0 (CC0, see tools/home-scene/Kenney.txt).
- The room client references the DSH pet pack by PC2005-cloud (CC BY-NC-SA 4.0).
  Attribution is retained. No avatar videos or private photos are included here.
  Provide separately licensed local footage to enable animated character playback.
- The external dsh-fishbowl-town plugin is not redistributed. The optional Linux
  adapters in conf/scripts target an installation managed by the operator.

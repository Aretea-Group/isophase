# Changelog

## [1.1.0](https://github.com/Aretea-Group/isophase/compare/v1.0.2...v1.1.0) (2026-12-17)


### Features

* **investigator:** PRD-13 — query skills and schema coverage ([e35b48c](https://github.com/Aretea-Group/isophase/commit/e35b48cc6e0fc3574034e0338ed995ae3d555cca))
* **investigator:** PRD-13 Phase 1 — query skills, tool repairs, one hash move ([f85f370](https://github.com/Aretea-Group/isophase/commit/f85f37085d67fe32e6a5da90feca311282a91b44))
* **investigator:** PRD-13 Phase 2 — schema coverage behind a flag ([30953eb](https://github.com/Aretea-Group/isophase/commit/30953eb19b315a7fbac85a292fa8be68ce5e0be5))
* **sentinel-client:** PRD-13 §12 A5 — Azure schema coverage; AC6, AC12 ticked ([09e19da](https://github.com/Aretea-Group/isophase/commit/09e19da73c1dd2b52d7393d03731121f6c9385aa))


### Bug Fixes

* **infra:** copy the cli workspace manifest into the mock-sentinel image ([ee5cb87](https://github.com/Aretea-Group/isophase/commit/ee5cb87931d26b16b4817566520c9c78e7c7565f))
* **investigator:** PRD-13 §12 A4 — offer `source` only with several sources ([ef947ff](https://github.com/Aretea-Group/isophase/commit/ef947ff300791881d080b73a000eea69bd9f3348))
* **investigator:** PRD-13 build review — trace coverage calls, label, docs ([4e5c2d6](https://github.com/Aretea-Group/isophase/commit/4e5c2d6e14d7ad3bb379289f37fcbc8b65242440))

## [1.0.2](https://github.com/Aretea-Group/isophase/compare/v1.0.1...v1.0.2) (2026-12-15)


### Bug Fixes

* **deps:** upgrade Pi to 1.1 and OpenTUI to 0.9 ([5b31046](https://github.com/Aretea-Group/isophase/commit/5b3104624bee6500f83e4d575e38a0070b894644))
* **deps:** upgrade Pi to 1.1 and OpenTUI to 0.9 with the minor and patch bumps ([29e733e](https://github.com/Aretea-Group/isophase/commit/29e733ef385c794bec778d13aba43de01c9496bd))

## [1.0.1](https://github.com/Aretea-Group/isophase/compare/v1.0.0...v1.0.1) (2026-12-15)


### Bug Fixes

* **contracts:** close the last KQL egress spellings the recheck found ([0e443db](https://github.com/Aretea-Group/isophase/commit/0e443db2166c76853b1023107fe1e79f52c12faf))
* **investigator:** close PRD-12 build-review gaps ([dea3527](https://github.com/Aretea-Group/isophase/commit/dea3527c8dbfee22a44686f48bb610473dba1f3c))
* **investigator:** close PRD-12 recheck gaps in defang and KQL egress ([f1deb6d](https://github.com/Aretea-Group/isophase/commit/f1deb6d3608b3aae9af34b129647885cb2101a33))
* **investigator:** close the web and query exfiltration paths for unattended runs ([962e427](https://github.com/Aretea-Group/isophase/commit/962e42797eef65e85ea659e284c83178e0bbdbb8))

## [1.0.0](https://github.com/Aretea-Group/isophase/compare/v0.1.1...v1.0.0) (2026-10-05)


### Chores

* release 1.0.0 ([9b42bee](https://github.com/Aretea-Group/isophase/commit/9b42beeeb9637054b0d341eaa7bb40fc3f45a2b8))

## [0.1.1](https://github.com/Aretea-Group/isophase/compare/v0.1.0...v0.1.1) (2026-10-05)


### Features

* **release:** release-please and a granular npm token (PRD-11 A2, ADR 014 §6) ([531fdf8](https://github.com/Aretea-Group/isophase/commit/531fdf8216e3f96434745c53284319ff5eb46e4e))
* **release:** release-please owns versions; publish with a granular npm token (PRD-11 A2, ADR 014 §6) ([356b687](https://github.com/Aretea-Group/isophase/commit/356b6871aac174beafa08a2c401b432990a48b9c))


### Bug Fixes

* **release:** the publish step passes the tag explicitly; never read GITHUB_REF_NAME ([05c9cbe](https://github.com/Aretea-Group/isophase/commit/05c9cbedd117d5ef8b61980845873015cd65d92c))

# Changelog

## [1.3.2](https://github.com/Aretea-Group/isophase/compare/v1.3.1...v1.3.2) (2026-12-29)


### Bug Fixes

* **investigator:** failed and cancelled attempts count towards the spend ceiling ([842e771](https://github.com/Aretea-Group/isophase/commit/842e771f98642ca3a18c5219ea9f5939a4109c83))
* **investigator:** failed and cancelled attempts count towards the spend ceiling ([b477653](https://github.com/Aretea-Group/isophase/commit/b477653cce460b7e1240225e5716ebba5fa32f77))

## [1.3.1](https://github.com/Aretea-Group/isophase/compare/v1.3.0...v1.3.1) (2026-12-29)


### Bug Fixes

* **investigator:** one stop delivered twice is still a clean stop ([412ab0f](https://github.com/Aretea-Group/isophase/commit/412ab0f26b7ebc961f9c8e0f66dfea24cbfb8aa0))
* **investigator:** one stop delivered twice is still a clean stop ([7f428cb](https://github.com/Aretea-Group/isophase/commit/7f428cbb704637f5fdc7710c5351a302dac5068e))

## [1.3.0](https://github.com/Aretea-Group/isophase/compare/v1.2.1...v1.3.0) (2026-12-29)


### Features

* **investigator:** the watch loop leaves a live sweep's alerts to it (PRD-16 §8 A1) ([95e37f7](https://github.com/Aretea-Group/isophase/commit/95e37f7cda426f83993ffaa0d278e7e7cf698059))
* **investigator:** the watch loop retries unfinished alerts and reports its status (PRD-16) ([e6a31d9](https://github.com/Aretea-Group/isophase/commit/e6a31d9d60063ba2821370d70867ebc742dbfeb0))
* **investigator:** the watch loop tries unfinished alerts again, across restarts (PRD-16 Phase 1) ([38704ba](https://github.com/Aretea-Group/isophase/commit/38704ba6bba24989e2f1f7da15b20ae507cd6ae5))
* **investigator:** the watch loop writes a status file for a monitor (PRD-16 Phase 2) ([6b095b1](https://github.com/Aretea-Group/isophase/commit/6b095b1e6d8bebf93631da72c91c7e9ad3829237))

## [1.2.1](https://github.com/Aretea-Group/isophase/compare/v1.2.0...v1.2.1) (2026-12-22)


### Bug Fixes

* **deps:** clear the nine open advisories; take Dependabot's tool bumps, without Pi ([8e0ed57](https://github.com/Aretea-Group/isophase/commit/8e0ed57913c908b231d7459288611f22f0508a58))
* **deps:** clear the nine open advisories; tool bumps without Pi ([dcd03cc](https://github.com/Aretea-Group/isophase/commit/dcd03cce74e6b89376164ad89a2106543d227967))

## [1.2.0](https://github.com/Aretea-Group/isophase/compare/v1.1.0...v1.2.0) (2026-12-22)


### Features

* **console:** Looked at is one line per source — checks, span, and its empty and failed counts (PRD-15 §12 A7) ([0885d45](https://github.com/Aretea-Group/isophase/commit/0885d454196e145ef3b1e110b72438dc67569562))
* **console:** the analyst window — Case, Investigation and Raw tabs (PRD-15 Phase 1) ([40c3336](https://github.com/Aretea-Group/isophase/commit/40c33362b1ac857c438056d86ec006451c039078))
* **console:** thin rules between the Case tab's sections; leaving a detail keeps the selection in view (PRD-15 §12 A8) ([487107f](https://github.com/Aretea-Group/isophase/commit/487107fcc2dc1d1c7ce75e3fe5ca9fc53c8ad56a))
* **contracts:** classifier, KQL text helpers, bands, assessment label and citation token move to @soc/contracts (PRD-15 Phase 1) ([ab2cece](https://github.com/Aretea-Group/isophase/commit/ab2cece9014d9d5beb48c635aecc2a6eeb03de5f))
* **evaluate:** report PRD-15's contract columns and score the same (D14) ([4eb1eae](https://github.com/Aretea-Group/isophase/commit/4eb1eae08fa1259de4579c036914595bbbc54955))
* **investigator:** entities carry a role, not a verdict — affected, source, involved, unknown (PRD-15 §12 A6) ([309d36e](https://github.com/Aretea-Group/isophase/commit/309d36e631f07ce48063ad985892bf12dcc97d0c))
* **investigator:** evidence is written '&lt;Table&gt;: &lt;fact&gt; [qN]' and web pages stay out of it — the second D16 revision (PRD-15 §12 A4) ([7bbf162](https://github.com/Aretea-Group/isophase/commit/7bbf162b73e4152036d8c9d6b50715b333a82cc2))
* **investigator:** harness records a query_step trace event for every query call (PRD-15 Phase 1, D4) ([889f3a9](https://github.com/Aretea-Group/isophase/commit/889f3a99ff80af8ad4388de259274c8beceb1ffe))
* **investigator:** the agent's contract — purpose, citation ids, the D8 fields (PRD-15 Phase 2) ([d038c6c](https://github.com/Aretea-Group/isophase/commit/d038c6c1bddae1c18d9e79a1cf0f1ad3b56bfd47))
* **investigator:** the comment carries PRD-15's new fields, and the full form a Looked at line ([0a6446f](https://github.com/Aretea-Group/isophase/commit/0a6446f60608c1c1b5590ebfebf5112b4be05758))
* **investigator:** the comment states the agent's assessment in words, in the Case order (PRD-15 Phase 1, D12) ([ed9c24e](https://github.com/Aretea-Group/isophase/commit/ed9c24e1191b42e27f480c09d97c8d21a6942e8f))
* **investigator:** the run record learns PRD-15's summary fields, citations and cited calls ([80915dc](https://github.com/Aretea-Group/isophase/commit/80915dc55b8de4ed351b0eb7a49ff038e8bd8c31))
* PRD-15 — the analyst window and the assessment contract ([c5ccf52](https://github.com/Aretea-Group/isophase/commit/c5ccf52e7b337a5a38b7d7b68a00797f0c18dfda))


### Bug Fixes

* **comment-corpus:** AC8 checks only the renderer's own words; PRD-15 amendments A2 and A3, AC8 ticked — Phase 1 closed ([bc6ed43](https://github.com/Aretea-Group/isophase/commit/bc6ed4340e1a1de898fb2f80d302f321a35acef1))
* **console:** a cited web step shows its search or URL and takes its id from the result's prefix; Looked at's detail lists every count; pane [3] is Alert in help — the PRD-15 build review ([4248d81](https://github.com/Aretea-Group/isophase/commit/4248d81a839cf9b179cab589c46ff5c3a0c46028))
* **console:** a light palette, chosen from the background the terminal reports ([7de4a63](https://github.com/Aretea-Group/isophase/commit/7de4a633754896819cef96e2f1722c5a8df76150))
* **console:** a rejected submission reads as rejected, with its first complaint; row counts skip the citation prefix; the AC12 pilot gate script ([56377ea](https://github.com/Aretea-Group/isophase/commit/56377eae18e6c363e27676a7c643b726fe1903ac))
* **console:** a turn's reasoning wraps inside the Investigation pane, three lines at most ([d9903e2](https://github.com/Aretea-Group/isophase/commit/d9903e26e3a84265f402a775d92af20209046ddd))
* **console:** build review of the live-test fixes — pane [3] on config and help, the picker keeps its scroll going up ([317efab](https://github.com/Aretea-Group/isophase/commit/317efabe87d6209bd5063561ebd11bed4beee840))
* **console:** colour for the call and real problems only; quieter light text; pane [3] stands aside for the Case tab ([713be94](https://github.com/Aretea-Group/isophase/commit/713be941df964927799d8a567874786aa403ad2b))
* **console:** light palette, colour by meaning, wrapping and a model picker that scrolls ([75cd31d](https://github.com/Aretea-Group/isophase/commit/75cd31d532e616f84582991f03a6d643c0ada602))
* **console:** Looked at's full counts break between classes, never inside one ([75cb4b6](https://github.com/Aretea-Group/isophase/commit/75cb4b6d0c96700e5c519566c7fe90e9b1bfa463))
* **console:** read runs written with entity roles — the console's schema still required `state` ([440e8d9](https://github.com/Aretea-Group/isophase/commit/440e8d98364e599aed8a46e65239f3767d0665af))
* **console:** the live follow rule keeps its own flag, so `g` is not undone by the next step; AC13 ([af5db20](https://github.com/Aretea-Group/isophase/commit/af5db2030c6cf4de5b40add8289957d5a21d1272))
* **console:** the model list shrinks to fit a short terminal so ↓ visibly moves; Claude 5.5 models are offered ([81111f8](https://github.com/Aretea-Group/isophase/commit/81111f8cd4f559b9601daccca4a56cf247ac7bf6))
* **contracts:** citations read grouped ids, [q5, q8], and table match reads a union's tables — the D16 revision after the contract pilot ([9b38c67](https://github.com/Aretea-Group/isophase/commit/9b38c67b92c7447cac3bdababfdbbcb601ecd60d))
* **contracts:** tablesRead reads a parenthesised union leg, and the pilot gate matches against the cited KQL — AC12 passes on the third pilot ([ee08a4f](https://github.com/Aretea-Group/isophase/commit/ee08a4fa16f8b75f60c8ed1eae1a0fa12b298a71))
* **evaluate:** a run whose only draw failed stays in its arm's condition — the shape comes from the recorded submission hash ([b5bf3ac](https://github.com/Aretea-Group/isophase/commit/b5bf3ac4d685bb1d30053b798dbe589fec998c87))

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

# PRD-11 — npm distribution and release flow

**Status:** Complete — see `docs/adr/014-one-published-package.md` §6 for the token deviation (npm rejects this repository's immutable OIDC subject)
**Produces:** ADR 014 — One published package, one command surface
**Amends:** ADR 007 §2, `AGENTS.md` §2, §5, `docs/roadmap.md` §11 (narrowed, not closed)
**Reverses:** PRD-9 §3 ("publishing to npm" leaves the non-goal list)
**Full text:** `git show 09f5420:"docs/prd-11-npm-distribution-and-release-flow.md"` — docs(readme): install the package before you clone (PRD-11 Phase 4), 2026-10-05

Track A — a real Defender or Sentinel tenant — needed no Docker and no fixtures, but still asked an
operator to clone the repository and run `bun run` scripts that only exist inside the clone, which
roadmap §11 called "the wrong shape for someone whose job is responding to alerts". Nothing carried
a version either: every package was `private` at `0.0.0`, there was no release event, and a run
artifact could not name the Isophase that produced it.

Shipped 2026-10-05 as `@aretea-group/isophase` on npm (1.0.0 is current). One `isophase` bin over a
single command table (`apps/cli/src/commands.ts`), with `init` writing a `.env` and provisioning
nothing (`apps/cli/src/init.ts`). `scripts/build-package.ts` bundles the workspace into `dist/cli.js`
with the third-party packages external. The version is in `isophase --version` and in each run
artifact's `provenance.packageVersion`, which stays outside ADR 008's comparison key. Releases run
through release-please (`release-please-config.json`): merging its pull request creates the tag, the
GitHub Release and `CHANGELOG.md`, and `.github/workflows/release.yml` publishes with provenance.
Planned but not built as written: token-free publishing through npm trusted publishing (OIDC). npm
rejects the immutable subject GitHub issues to this repository
([npm/cli#9969](https://github.com/npm/cli/issues/9969)), so a rotated granular token publishes
until that is fixed (ADR 014 §6).

**Corrected during build.** The scope is `@aretea-group`, not `@aretea` (a third party holds it). The
artifact is a CI-built bundle, not unbuilt source, because consumers cannot resolve `workspace:*`
dependencies on private packages.

**Platform facts kept here.** A `.ts` bin with a `#!/usr/bin/env bun` shebang runs under `bunx` and
`npx --no-install` with Bun on `PATH`. A trusted publisher can only be configured on a package that
already exists on npm. While a trusted publisher exists, npm tries OIDC first and never falls back to
the token. `@opentui/core` needs Node 26.4+ with `--experimental-ffi`. The bundling facts are in ADR
014 §1.

**Amendments.** A1 (2026-10-02) added AC28, a scripted new-person install, `init` and investigation
run against the packed tarball. A2 (2026-10-05) moved versions and releases to release-please: it
reversed the §3 non-goal on changelogs, superseded AC14, AC15, AC17 and AC21 (proven as written
first), and added AC29 and AC30. Final tally: 30 ticked, 0 dropped, 0 carried, 0 open; checked
2026-12-15 with `bun test apps/cli scripts` (191 pass, 1 skip, and AC29 failing only under local Bun
1.3.13's YAML `on:` parsing, green in CI).

**Superseded non-goals.** §3 records what *this phase* did not do; it does not bind later phases.

- §3 "automated changelogs or version-bump pull requests" — built by A2 (release-please).
- §3 running on Node without Bun, and a configuration file beside `.env` — `docs/roadmap.md` §11.
- §3 a compiled binary or a container image — `docs/roadmap.md` §11, narrowed by this PRD.
- §3 `init` provisioning anything — a standing non-goal in `AGENTS.md` §2.
- §3 publishing the lab — still out; Track B stays clone-only (`AGENTS.md` §5).
- §3 changing the environment defaults, and Node-side library consumers — still out; the package
  exposes a `bin` and no `exports`.

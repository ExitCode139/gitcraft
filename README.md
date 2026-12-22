# GitCraft

A fast, privacy-first Git client built with Tauri 2 + Rust + Lit. Windows-first,
cross-platform capable, no telemetry, no account required.

GitCraft is a derivative work of [Gitnado](https://github.com/hegsie/gitnado)
(MIT License, Copyright (c) 2025 Ben Hegarty), rebranded and reworked toward a
Tower-inspired interaction experience. Upstream attribution: see [NOTICE](NOTICE).

## Status

Active development — current release tag: [v0.4.0](https://github.com/ExitCode139/gitcraft/tags).
The architecture, interaction targets, and AI strategy are documented in
[docs/DESIGN.md](docs/DESIGN.md); per-wave design docs live in
`docs/superpowers/specs/`.

## Features

**Repository work**

- Commit graph with branch/tag decoration
- Working-copy view with hunk-level staging and a diff viewer
- Commit details dock with a resizable split; cherry-pick and interactive rebase
- Blame and Git LFS support
- Worktrees and submodules as first-class sidebar sections
- Stashes, tags, and a Branches Review mode (base/compare with changed files)

**AI — bring your own provider**

- Commit message generation streamed token-by-token into the commit box
- 13 providers: hosted APIs, local servers (unsloth/strata presets), and CLI
  proxies (claude / codex / gemini / pi / opencode)
- Per-request provider picker, fail-closed network gating, security locks

**Integrations & navigation**

- GitHub / GitLab / Azure DevOps / Bitbucket: OAuth, PR list and detail views
- Forks: bulk-sync center mode plus a dedicated GitHub sidebar section
- Command palette, keyboard-first navigation, and an output panel that logs
  every git invocation

## Design system

- Typography: Geist Variable + JetBrains Mono Variable, self-hosted (SIL OFL
  1.1), 13px base scale with tabular numerals
- Icons: vendored Lucide subset (ISC — see `src/ui/ICONS-LICENSE.txt`), one
  app-wide stroke weight
- Light and dark themes share a single retuned palette: Primer-style neutrals
  with one restrained accent per theme

## Development

Requirements: Node.js >= 20, Rust >= 1.95, Visual Studio Build Tools (Windows),
NASM (for the vendored OpenSSL build).

```sh
npm install
npm run tauri:dev    # dev run
npm test             # contract + unit tests
npm run typecheck    # tsc (app + e2e)
npm run test:e2e     # Playwright e2e (see e2e/README.md)
npm run build        # production frontend build
```

The `version` in the three manifests (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) intentionally stays at `0.1.0`; the shipped build embeds a git-derived marker (e.g. `0.1.0+349.gf252f2f`) instead. Releases are cut as minor-bumped tags (v0.1.0 → v0.4.0). At the v0.4.0 tag the suite stands at 6,883 unit tests and 1,534 e2e tests.

Rust advisory check: `cargo install cargo-audit` once, then run `node scripts/cargo-audit-check.mjs` (it honours `src-tauri/.cargo/audit.toml`).

> Note for Windows: run a fresh `npm.cmd run dev` and let it warm up before a
> full e2e sweep — a stale dev server's HMR-stamped module graph breaks
> dynamic-import-based specs (see the ledger in `.superpowers/`).

## License

MIT — see [LICENSE](LICENSE). The upstream copyright notice is retained per the
MIT terms. Bundled open assets keep their licenses: Geist / JetBrains Mono
(SIL OFL 1.1), Lucide icons (ISC).
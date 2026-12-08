# GitCraft

A fast, privacy-first Git client built with Tauri 2 + Rust + Lit. Windows-first,
cross-platform capable, no telemetry, no account required.

GitCraft is a derivative work of [Gitnado](https://github.com/hegsie/gitnado)
(MIT License, Copyright (c) 2025 Ben Hegarty), rebranded and reworked toward a
Tower-inspired interaction experience. Upstream attribution: see [NOTICE](NOTICE).

## Status

Early development (P0). The architecture, interaction targets, and AI strategy
are documented in [docs/DESIGN.md](docs/DESIGN.md).

## Features (inherited from the upstream base)

- Commit graph, diff viewer, blame, hunk-level staging
- Interactive rebase, cherry-pick, worktrees, submodules, Git LFS
- GitHub / GitLab / Azure DevOps / Bitbucket integration
- AI commit message generation (API providers + local servers)
- Command palette, keyboard-first navigation

## Development

Requirements: Node.js >= 20, Rust >= 1.95, Visual Studio Build Tools (Windows),
NASM (for the vendored OpenSSL build).

```sh
npm install
npm run tauri:dev    # dev run
npm test             # contract + unit tests
npm run build        # production frontend build
```

## License

MIT — see [LICENSE](LICENSE). The upstream copyright notice is retained per the
MIT terms.
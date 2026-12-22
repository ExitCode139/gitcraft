#!/usr/bin/env node
/**
 * Rust advisory check (audit remediation, spec 2026-12-22).
 *
 * Runs `cargo audit` against the src-tauri workspace, honouring the ignore
 * list in src-tauri/.cargo/audit.toml. Exits non-zero when there are
 * unignored findings, so it can gate a release.
 *
 * cargo-audit is not a bundled dependency — install it once with:
 *   cargo install cargo-audit
 * Then run: node scripts/cargo-audit-check.mjs
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const srcTauri = join(repoRoot, 'src-tauri');

// cargo-audit lives on PATH as a cargo subcommand; point at the install if absent.
const probe = spawnSync('cargo-audit', ['--version'], { stdio: 'ignore' });
if (probe.error) {
  console.error('cargo-audit is not installed. Run: cargo install cargo-audit');
  process.exit(1);
}

const result = spawnSync('cargo', ['audit'], { cwd: srcTauri, stdio: 'inherit' });
process.exit(result.status ?? 1);
# i18n full coverage + Spanish/Chinese locales (design)

Date: 2026-12-21. Status: approved in conversation (user: "可以，对了，……请做
修改，并且也请完善 i18n" — approving the es/zh short design and expanding scope
to migrating all hardcoded UI strings).

## Intent

GitCraft ships `@lit/localize` in RUNTIME mode with 215 `msg()` units and one
translation (fr), but the application is overwhelmingly hardcoded English:
a full-codebase inventory (215 files scanned) found **~2,050 user-facing
strings across 143 files** that never reach the localization pipeline —
including every string added by recent feature waves (AI/MCP, worktree clean,
stash, cherry-pick, stacked PRs, analytics, terminal, keyboard shortcuts,
Tower menubar). The user asked for two things:

1. Migrate all of those hardcoded strings into `msg()`/`str`` so the app is
   actually localizable end to end ("之前是硬编码……请做修改，并且也请完善
   i18n").
2. Add Spanish (`es`) and Simplified Chinese (`zh`) as shipped locales.

## Goals

- Every user-facing string rendered by the app goes through `msg()` (static)
  or `str``` (interpolated). After this round, adding a locale is a pure
  translation exercise: extract → translate → build.
- `es` and `zh` (Simplified Chinese) ship alongside `en` (source) and `fr`.
- `zh-TW`/`zh-HK` (Traditional) deliberately fall back to English for now —
  Traditional is its own locale and a wrong-script translation is worse than
  English.
- Contract test (`scripts/i18n-coverage.test.mjs`) enforces per-locale
  completeness for fr/es/zh: any `msg()` unit missing from any shipped
  locale turns the build red. The fr-specific test is parameterized over all
  shipped locales.
- The Chinese terminology (Git terms: 提交/暂存/分支/变基/cherry-pick handling)
  is reviewed by the user before push; a terminology table is delivered with
  the samples.

## Non-goals

- No ICU plural/gender support. `@lit/localize` msg/str has none; affected
  strings (~15, e.g. "N files would conflict") use simple phrasing that
  translates acceptably. Follow-up round if users complain.
- No locale picker UI change beyond what `src/i18n/index.ts` already renders
  (the settings language menu gains the two entries via localeNames).
- No translation of technical identifiers (see Exclusions).
- No Rust-side changes; no changes to the build-marker pipeline.
- No machine-translation service; translations are generated in-session and
  human-reviewed (user reviews zh; fr/es get a native-speaker pass later).

## Constraints

- **Ordering**: finalize ALL English `msg()` sources first (waves below),
  then run `localize:extract` once and translate fr-new + es + zh in one
  pass. Translating twice (215 now, ~2,050 later) is the failure mode being
  avoided.
- **Never wrap**: strings used in comparisons, map/object keys, IPC command
  arguments, git arguments, storage keys, product names, or log output.
  Wrapping any of these breaks logic silently; reviewers check for this
  pattern in every wave diff.
- Exclusions (stay English by design): build-info marker + Settings "Built:"
  line (technical identifier per the build-marker spec), brand names
  (GitCraft, Claude Code, Codex CLI, Gemini CLI, Copilot CLI, Cursor,
  VS Code), i18n endonyms, log/console strings, `stack-pr-table.ts` markdown
  (written into GitHub PR descriptions, not app UI), developer assertions,
  `icons.ts` SVG data, canvas FPS debug overlay, terminal emulation output.
- Bug fix riding along: `ui-modal.ts` close button `aria-label="Back"` is a
  copy-paste bug → `"Close"` (migrated through msg() like everything else).
- `settings.store.ts` lines 41–44 carry raw whitespace-mode labels whose
  msg() twins exist at 57–60 — the raw ones get wired to the existing msg()
  keys, not new ones.
- Gates per wave: `npm.cmd test` 0 failed, typecheck 0, eslint clean on
  touched files, targeted e2e where a behavior surface changed; full fresh
  warm sweep + build chain + install only at the end of the whole round.
- Chinese review before push: terminology table + per-surface samples to the
  user; push waits for confirmation.

## Design

### Migration conventions

- Static text: `msg('English source')` — import `{ msg }` (add `str` where
  needed) from `@lit/localize`, matching existing file style.
- Interpolated text: `str` tag: `str\`Switched to ${refName} — stash
  conflicts need resolution\``. Literal parts are the translation unit;
  placeholders stay code.
- Attributes: `aria-label="${msg('Close')}"`, `title=`, `placeholder=` all
  migrate normally inside Lit templates.
- Canvas `fillText` (graph column headers): `msg()` works anywhere; the six
  headers (SHA/COMMIT/AUTHOR/DATE/CHANGES/TIME) migrate — SHA stays SHA in
  all locales (technical), the rest translate.
- Service/util message builders (toasts, confirms, throw-fallbacks that
  surface in UI): migrate — they are user-facing. `log.*` calls never.
- Plural-ish strings: keep one phrasing per unit; no count-conditional
  splitting in this round.

### Locale plumbing (phase 4)

- `lit-localize.json`: targetLocales gains `"es"`, `"zh"` (fr stays).
- `src/i18n/index.ts`:
  - `localeNames`: `es: 'Español'`, `zh: '中文'` (endonyms, untranslated).
  - `localeLoaders`: dynamic imports for the generated es/zh bundles.
  - `resolveLocale`: `es-*` → es; `zh-CN`/`zh-SG`/`zh-Hans` → zh;
    `zh-TW`/`zh-HK`/`zh-Hant` → English (no Traditional bundle exists).
- `localize:extract` produces XLIFF for all four locales; translate
  fr's ~1,835 new units, es and zh in full (~2,050 each).
- `localize:build` compiles the runtime catalogs.
- `scripts/i18n-coverage.test.mjs`: replace the fr-only parameterization with
  a loop over every shipped locale; a missing or empty target unit fails.
- `docs/localisation.md`: language table + workflow update.

### Waves (phase 3)

Disjoint file sets; each wave ends reviewed + gated + committed (atomic per
wave, conventional commits `feat(i18n): ...`):

1. chrome: ui-menubar, ui-toolbar, ui-statusbar, ui-shell residuals,
   ui-command-palette, ui-modal bug fix (~140)
2. sidebar: branch-list, sidebar, tag-list, stash-list, pr-list,
   worktree-list, submodule-list (~163)
3. center/right/panels/graph: diff-view, image-diff, blame-view,
   file-history, right-pane, commit-details, merge-editor, commit-panel,
   analytics, terminal, output panels, ai-explain-drawer, working-copy,
   branches-review, commit-list/detail, forks, pr-detail, canvas-renderer (~330)
4. dialogs A: profile-manager, github, azure-devops, gitlab, gpg, gitignore,
   export-import, remote, keyboard-shortcuts (~362)
5. dialogs B: remaining ~40 dialog files (~470)
6. services/utils: palette-commands, keyboard.service, error-suggestion,
   remote-operations, git/remotes, credential/oauth services, push-guardrail,
   commit-selection, merge-preview, maintenance-confirms, worktree-removal,
   format, discard-confirm, rebase/restack/stack utils, and the rest (~500)

## Testing

- Every wave: unit suite green (existing pins must not break — wrapped
  strings change rendered DOM text only in non-en locales; en rendering is
  byte-identical because msg() returns the source).
- Contract: coverage test extended per locale (phase 4).
- E2E: en output unchanged by construction; a sample of specs asserting
  exact English copy must stay green — they are the regression net for
  accidental wrapping of non-display strings.
- Manual: language switch to es/zh in the installed app (settings menu) spot
  checks per surface; zh terminology review with user before push.

## Rollout

Migration waves and locale plumbing land as separate commits on master.
Single build chain + install at the end of the round (user decides whether
the installed app gets refreshed this round or deferred).
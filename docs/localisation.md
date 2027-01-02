# Localisation

Gitnado uses [`@lit/localize`](https://lit.dev/docs/localization/overview/) in
**runtime mode**. The active locale is a normal setting (Settings → Appearance →
Language): changing it swaps the templates in place and every migrated component
re-renders, with no restart and no page reload. Transform mode — the other option
— compiles one bundle per locale and needs a reload to switch, which is the wrong
trade for a desktop app with a language picker.

## What is localised today

Every user-facing string in `src/` goes through `msg()` / `msg(str``)`: the
migration wrapped every call site, and each file below contains at least one.
The list is derived, not hand-kept — `scripts/i18n-coverage.test.mjs` fails if
a file gains or loses a `msg()` call and this list does not follow.

- `src/graph/canvas-renderer.ts`
- `src/palette-commands.ts`
- `src/services/ai-explain.service.ts`
- `src/services/ai-review.service.ts`
- `src/services/ai.service.ts`
- `src/services/change-feed.service.ts`
- `src/services/command-palette-loader.ts`
- `src/services/credential.service.ts`
- `src/services/dialog.service.ts`
- `src/services/error-suggestion.service.ts`
- `src/services/fork.service.ts`
- `src/services/git/ai-workspace.ts`
- `src/services/git/branches-tags.ts`
- `src/services/git/providers.ts`
- `src/services/git/remotes.ts`
- `src/services/git/repository.ts`
- `src/services/git/security-credentials.ts`
- `src/services/git/shared.ts`
- `src/services/keyboard.service.ts`
- `src/services/mcp-snippets.ts`
- `src/services/mcp.service.ts`
- `src/services/oauth.service.ts`
- `src/services/open-location.service.ts`
- `src/services/operation-flow.service.ts`
- `src/services/pull-request.service.ts`
- `src/services/push-guardrail.service.ts`
- `src/services/remote-operations.service.ts`
- `src/services/remote-ops-coordinator.ts`
- `src/services/repo-telemetry.service.ts`
- `src/services/repository-open.service.ts`
- `src/services/security-sync.service.ts`
- `src/services/stack-pr.service.ts`
- `src/services/terminal.service.ts`
- `src/services/unified-profile.service.ts`
- `src/services/update.service.ts`
- `src/services/watcher.service.ts`
- `src/services/window-drop.service.ts`
- `src/services/workspace.service.ts`
- `src/stores/settings.store.ts`
- `src/ui/center/ui-branches-review.ts`
- `src/ui/center/ui-commit-detail.ts`
- `src/ui/center/ui-commit-list.ts`
- `src/ui/center/ui-forks.ts`
- `src/ui/center/ui-pr-detail.ts`
- `src/ui/center/ui-working-copy.ts`
- `src/ui/chrome/ui-menubar.ts`
- `src/ui/chrome/ui-shell.ts`
- `src/ui/chrome/ui-statusbar.ts`
- `src/ui/chrome/ui-toolbar.ts`
- `src/ui/common/ui-modal.ts`
- `src/ui/common/ui-progress-indicator.ts`
- `src/ui/common/ui-toast.ts`
- `src/ui/dialogs/ui-account-repo-picker.ts`
- `src/ui/dialogs/ui-account-selector.ts`
- `src/ui/dialogs/ui-agent-sessions-dialog.ts`
- `src/ui/dialogs/ui-ai-review-panel.ts`
- `src/ui/dialogs/ui-ai-routing-ledger.ts`
- `src/ui/dialogs/ui-ai-staging-modal.ts`
- `src/ui/dialogs/ui-azure-devops-dialog.ts`
- `src/ui/dialogs/ui-bisect-dialog.ts`
- `src/ui/dialogs/ui-bitbucket-dialog.ts`
- `src/ui/dialogs/ui-branch-cleanup-dialog.ts`
- `src/ui/dialogs/ui-change-feed-dialog.ts`
- `src/ui/dialogs/ui-changelog-dialog.ts`
- `src/ui/dialogs/ui-checkpoints-dialog.ts`
- `src/ui/dialogs/ui-cherry-pick-dialog.ts`
- `src/ui/dialogs/ui-clean-dialog.ts`
- `src/ui/dialogs/ui-clone-dialog.ts`
- `src/ui/dialogs/ui-command-palette.ts`
- `src/ui/dialogs/ui-commit-composer-dialog.ts`
- `src/ui/dialogs/ui-commit-panel.ts`
- `src/ui/dialogs/ui-compare-branches-dialog.ts`
- `src/ui/dialogs/ui-config-dialog.ts`
- `src/ui/dialogs/ui-conflict-resolution-dialog.ts`
- `src/ui/dialogs/ui-create-branch-dialog.ts`
- `src/ui/dialogs/ui-create-tag-dialog.ts`
- `src/ui/dialogs/ui-credentials-dialog.ts`
- `src/ui/dialogs/ui-describe-dialog.ts`
- `src/ui/dialogs/ui-export-import-dialog.ts`
- `src/ui/dialogs/ui-github-dialog.ts`
- `src/ui/dialogs/ui-gitignore-dialog.ts`
- `src/ui/dialogs/ui-gitlab-dialog.ts`
- `src/ui/dialogs/ui-gpg-dialog.ts`
- `src/ui/dialogs/ui-hooks-dialog.ts`
- `src/ui/dialogs/ui-init-dialog.ts`
- `src/ui/dialogs/ui-interactive-rebase-dialog.ts`
- `src/ui/dialogs/ui-jira-dialog.ts`
- `src/ui/dialogs/ui-keyboard-shortcuts-dialog.ts`
- `src/ui/dialogs/ui-lfs-dialog.ts`
- `src/ui/dialogs/ui-mcp-consent-dialog.ts`
- `src/ui/dialogs/ui-migration-dialog.ts`
- `src/ui/dialogs/ui-oidc-dialog.ts`
- `src/ui/dialogs/ui-profile-manager-dialog.ts`
- `src/ui/dialogs/ui-prompt-dialog.ts`
- `src/ui/dialogs/ui-provider-dialog-base.ts`
- `src/ui/dialogs/ui-reflog-dialog.ts`
- `src/ui/dialogs/ui-remote-dialog.ts`
- `src/ui/dialogs/ui-repository-health-dialog.ts`
- `src/ui/dialogs/ui-scan-repositories-dialog.ts`
- `src/ui/dialogs/ui-search-dialog.ts`
- `src/ui/dialogs/ui-settings-dialog.ts`
- `src/ui/dialogs/ui-ssh-dialog.ts`
- `src/ui/dialogs/ui-start-agent-dialog.ts`
- `src/ui/dialogs/ui-submodule-dialog.ts`
- `src/ui/dialogs/ui-workspace-manager-dialog.ts`
- `src/ui/dialogs/ui-worktree-dialog.ts`
- `src/ui/mcp/ui-mcp-clients.ts`
- `src/ui/mcp/ui-mcp-external-servers.ts`
- `src/ui/mcp/ui-mcp-write-settings.ts`
- `src/ui/panels/ui-ai-explain-drawer.ts`
- `src/ui/panels/ui-analytics-panel.ts`
- `src/ui/panels/ui-commit-details.ts`
- `src/ui/panels/ui-merge-editor.ts`
- `src/ui/panels/ui-output-bar.ts`
- `src/ui/panels/ui-output-panel.ts`
- `src/ui/panels/ui-terminal-panel.ts`
- `src/ui/right/ui-blame-view.ts`
- `src/ui/right/ui-diff-view.ts`
- `src/ui/right/ui-file-history.ts`
- `src/ui/right/ui-image-diff.ts`
- `src/ui/right/ui-right-pane.ts`
- `src/ui/sidebar/ui-branch-list.ts`
- `src/ui/sidebar/ui-pr-list.ts`
- `src/ui/sidebar/ui-sidebar.ts`
- `src/ui/sidebar/ui-stash-list.ts`
- `src/ui/sidebar/ui-submodule-list.ts`
- `src/ui/sidebar/ui-tag-list.ts`
- `src/ui/sidebar/ui-worktree-list.ts`
- `src/ui/welcome/ui-welcome.ts`
- `src/utils/avatar-policy.ts`
- `src/utils/commit-selection.ts`
- `src/utils/commit-trailers.ts`
- `src/utils/discard-confirm.ts`
- `src/utils/format.ts`
- `src/utils/maintenance-confirms.ts`
- `src/utils/merge-preview.ts`
- `src/utils/rebase-messages.ts`
- `src/utils/recompose-plan.ts`
- `src/utils/ref-lock.ts`
- `src/utils/remote-availability.ts`
- `src/utils/repo-scoped-dialogs.ts`
- `src/utils/restack-plan.ts`
- `src/utils/restore-file.ts`
- `src/utils/stack-navigation.ts`
- `src/utils/tag-delete.ts`
- `src/utils/worktree-removal.ts`
- `src/utils/worktree-tabs.ts`

Things that stay English on purpose: brand and product names (GitHub, Git LFS,
Tauri, …), git command tokens and refs (`HEAD`, `pick`, `reword`, …), file
paths, URLs, example tokens, log and console output, terminal emulation, and
the build-info marker. Translation completeness for `fr`, `es` and `zh` is
enforced per locale by the same contract test.

## Locales we ship

| Code | Name     | Status                                        |
| ---- | -------- | --------------------------------------------- |
| `en` | English  | Source locale — the strings in code           |
| `fr` | Français | Fully translated                              |
| `es` | Español  | Fully translated                              |
| `zh` | 中文     | Simplified Chinese — fully translated         |

On a fresh install the language defaults to the system language when it is one
we ship (`fr-CA`, `fr-FR`, … resolve to `fr`; `zh-CN` resolves to `zh`) and
English otherwise. Traditional-Chinese tags (`zh-TW`, `zh-HK`, `zh-Hant`, …)
deliberately fall back to **English** rather than the Simplified bundle —
wrong-script output is worse than English. A persisted locale we no longer ship
falls back to English rather than failing to render.

## Adding a localised string

1. Import the helpers and mark the class:

   ```ts
   import { localized, msg, str } from '@lit/localize';

   @customElement('gn-thing')
   @localized() // re-renders the component when the locale changes
   export class GnThing extends LitElement { … }
   ```

2. Wrap user-visible text in `msg()`:

   ```ts
   html`<button>${msg('Open')}</button>`;
   showToast(msg('Failed to open repository'), 'error');
   ```

   For text with interpolation use the `str` tag, so the placeholder survives
   translation:

   ```ts
   msg(str`Opened workspace: ${workspace.name}`);
   ```

   `msg()` is not limited to components — it works anywhere, as long as whatever
   renders the result re-renders on a locale change.

3. Extract the new strings into the XLIFF files:

   ```bash
   npm run localize:extract
   ```

   This rewrites `src/i18n/xliff/<locale>.xlf`, adding a `<trans-unit>` for every
   `msg()` call and keeping the translations that already exist.

4. Translate. For each new `<trans-unit>` in `src/i18n/xliff/<locale>.xlf`, add
   a `<target>` next to the `<source>`:

   ```xml
   <trans-unit id="s1f7698c061c208c9">
     <source>Open</source>
     <target>Ouvrir</target>
   </trans-unit>
   ```

   Copy any `<x id="0" …/>` placeholder tags from the source into the target,
   in whatever order the sentence needs. A unit with no `<target>` falls back to
   the English source, so an untranslated string is a missing translation, not a
   broken build.

5. Regenerate the runtime template modules:

   ```bash
   npm run localize:build
   ```

6. Commit the component, the XLIFF files **and** the regenerated
   `src/i18n/generated/` modules.

## Adding a locale

1. Add its code to `targetLocales` in `lit-localize.json`.
2. Add its display name (endonym, e.g. `Deutsch`) to `localeNames` in
   `src/i18n/index.ts`, and add a loader entry to `localeLoaders` in the same
   file. TypeScript fails the build if the name is missing.
3. Run `npm run localize:extract`, translate the new
   `src/i18n/xliff/<locale>.xlf`, then `npm run localize:build`.

## Generated files: committed on purpose

`src/i18n/generated/locale-codes.ts` and `src/i18n/generated/locales/*.ts` are
generated by `npm run localize:build`, and they **are committed**. The app
imports them directly, so `npm run build`, `npm test` and the Tauri build would
all fail on a fresh clone if they were ignored, and CI does not run the
localisation toolchain. They are excluded from ESLint (see `eslint.config.mjs`)
because they are machine output — never edit them by hand; re-run the build
instead.

`src/i18n/xliff/*.xlf` is the translator-facing source of truth and is committed
too.

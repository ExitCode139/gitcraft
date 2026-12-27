# Config dangerous-key completion (batch D5 / audit value-level vectors)

Date: 2026-12-26
Status: approved-by-scope (user chose "full class sweep"); design below.
Batch: D (deferred audit items), item D5.
Baseline: master 6922808 (D7 shipped).

## Intent and why

Batch A-2 guarded the generic config-write doors (`set_config_value`,
`set_git_config`) with a denylist of git config keys whose *values* git
executes (`core.pager`, `core.editor`, `core.fsmonitor`, `core.sshCommand`,
`core.gitProxy`, `core.askpass`, `core.hooksPath`, `core.attributesFile`,
`diff.external`, `gpg.program`, `credential.helper`, plus the
`credential.*.helper` / `filter.*.{clean,smudge,process}` /
`{diff,difftool,mergetool}.*.cmd` families and the `alias.*` leading-`!`
value check).

The A-2 ledger note recorded the remainder: "Value-level vectors beyond
alias `!` (e.g. sequence.editor) noted for Batch D." Recon for D5 confirms
three key families whose values git runs but that the current denylist does
**not** cover. A generic door (`set_config_value` / `set_git_config`, both
reachable from the webview) can still plant them, so a later git invocation
that does not override the relevant env var executes the planted program --
the same stepping-stone RCE class A-2 closed for the rest of the list.

## The gaps (recon-confirmed)

| Key / family | Where git runs it | Why it is missed today |
|---|---|---|
| `sequence.editor` | `git rebase -i` edits the todo list through it (shell) | Not in `DANGEROUS_CONFIG_KEYS`; only `core.editor` is. GitCraft's own rebase flows set `GIT_SEQUENCE_EDITOR`/`GIT_EDITOR` env (which win over config), but a value planted through the generic door is executed by any *bare* rebase. |
| `gpg.ssh.program` | `git commit -S` / tag SSH signing (git >= 2.34) | `gpg.program` is guarded; the SSH-signing sibling is not. |
| `pager.<cmd>` family (`pager.log`, `pager.diff`, `pager.branch`, `pager.grep`, `pager.show`, `pager.tag`, ...) | git's pager.c resolves the per-command pager from `pager.<cmd>` and runs the value through a shell (verified: git's own t/t7006-pager.sh sets e.g. `pager.log` to a shell string and executes it) | Only `core.pager` (the default) is guarded; the per-command overrides are the same class and are missed. |

> Recon correction (2026-12-27, final whole-branch review): the original D5
> recon listed this family as `<cmd>.pager` (`diff.pager`, `log.pager`, ...).
> Those keys do not exist -- git ignores them. Verified against git's own
> t/t7006-pager.sh, the real family is `pager.<cmd>`; the shipped `.pager`
> suffix arm was corrected to a `pager.` prefix arm before this batch landed.

## Goals

- The generic config-write doors refuse every git config key whose value git
  executes, closing the D5 remainder of the A-2 stepping-stone class.
- The new refusals are pinned by tests that watch them fail before the fix
  (TDD) and that pin each input class the way D7 pinned its port classes.
- Safe keys (e.g. `user.name`, `user.email`, `test.safe.key`,
  `branch.<n>.remote`) keep going through untouched.

## Non-goals

- **Specialized config doors are NOT touched.** `set_editor_config` (writes
  `core.editor`), `set_merge_tool_config` (writes `mergetool.<tool>.cmd`),
  and `set_diff_tool` (writes `difftool.<tool>.cmd`) write denylisted keys
  *by design* -- they are the app's settings UI feature doors, and guarding
  them would break the feature. `set_credential_helper` already carries its
  own `validate_helper` (M4). The denylist's job is the *generic* doors; the
  specialized doors are trusted features. This tension is recorded, not
  changed.
- **Unset paths are NOT guarded** (removal cannot plant code) -- unchanged
  from A-2.
- **The `file.rs` editor-read path is NOT changed.** `open_in_editor` reads
  `core.editor` from config, but that key is already refused at every write
  door, so a malicious value cannot be planted through GitCraft. (Env vars
  `GIT_EDITOR`/`VISUAL`/`EDITOR` and `detect_fallback_editor` are outside the
  config-write threat model.)
- No allowlist rewrite. The denylist model stays; D5 completes it.

## Constraints

- `reject_dangerous_config_key` lowercases the key (`trim().to_ascii_lowercase()`)
  because git treats section/variable names case-insensitively. New entries
  and the new pattern must work on that lowercased key; no separate case
  handling is needed.
- The guard is shared: `set_config_value` (config.rs:261) and `set_git_config`
  (config.rs:642) both call `reject_dangerous_config_key`, so one edit covers
  both doors. `set_alias` only ever writes `alias.<name>` and is covered by
  the existing value-level `!` check.
- Match the existing code shape: exact entries in `DANGEROUS_CONFIG_KEYS`,
  prefix/suffix families in the `executable_by_pattern` branch of
  `reject_dangerous_config_key`, each with a comment.

## Approaches considered (scope)

Laid out to the user; they chose **full class sweep**:

- A. **Full class sweep (CHOSEN).** Add `sequence.editor` + `gpg.ssh.program`
  exact entries and a `*.pager` suffix pattern. Covers the whole
  "value is executed" key class, not just the one named example. Consistent
  with the Boil-the-Ocean ethos and with how A-2 already guarded the
  credential/filter/diff *families* by pattern rather than enumerating.
- B. Minimal: `sequence.editor` + `gpg.ssh.program` only. Leaves the pager
  family open -- inconsistent (core.pager guarded, diff.pager not) and a
  known same-class hole. Rejected.
- C. Literal-minimal: `sequence.editor` only. Leaves two known holes. Rejected.

## The how (builder calls)

- `sequence.editor` and `gpg.ssh.program` go in as **exact entries** in
  `DANGEROUS_CONFIG_KEYS` (each is one specific key; exact is precise and
  self-documenting). A `*.program` suffix was considered and rejected -- the
  only executable `.program` keys are these two, and exact entries avoid any
  chance of over-matching a future non-executable `.program` key.
- The pager family goes in as a **prefix pattern** `k.starts_with("pager.")`
  in the `executable_by_pattern` branch, with a comment naming the
  per-command pagers and the t7006 verification. A prefix (not enumeration)
  because the family is defined by the prefix and could grow. Key-level
  refusal of `pager.*` is fail-closed and deliberate: `pager.<cmd> = false`
  (disable the pager for a command) is also refused, consistent with
  `core.pager` already being refused -- the guard only sees the key.
  `color.pager` is a colorization boolean and is naturally allowed (it does
  not start with `pager.`); it is pinned safe in the tests. The existing
  exact `core.pager` entry is kept and remains load-bearing: the prefix arm
  does not subsume it (`core.pager` does not start with `pager.`).
- Error message stays the shared one ("Refusing to set dangerous git config
  key `<key>`"); no per-key messages.

## What's left to the builder

- TDD: write the refusal tests first (watch them fail), then add the entries
  + pattern, then re-run. Pin each class: `sequence.editor`, `gpg.ssh.program`,
  at least two `pager.<cmd>` keys (e.g. `pager.log`, `pager.diff`), and a
  safe-key passthrough. Extend the existing `dangerous_config_keys_are_rejected`
  table test if it enumerates keys.
- Run the config module + full `cargo test --lib` regression; commit.

## Test plan (pinned input classes)

1. `sequence.editor` refused by `reject_dangerous_config_key` directly and by
   `set_config_value` / `set_git_config`.
2. `gpg.ssh.program` refused (same three levels).
3. `pager.log` (and a second, e.g. `pager.diff`) refused via the prefix
   pattern; confirms the family, not just one key.
4. Case-insensitivity: e.g. `Sequence.Editor` / `PAGER.LOG` refused (the
   lowercase normalization already handles it; pin it).
5. Safe keys pass: `user.name`, `test.safe.key`, `color.pager` (and confirm
   `core.pager` is still refused after the pattern change).
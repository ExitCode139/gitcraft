//! CLI proxy AI providers (P4)
//!
//! Drive the coding CLIs the user already has logged in — `claude -p`,
//! `codex exec`, `gemini -p` — as first-class [`AiProvider`]s: zero API
//! keys, zero extra cost (DESIGN.md §5, the Tower-16 signature feature).
//!
//! The security posture is deliberately STRICTER than Tower's (DESIGN.md §5):
//! - Read-only: every CLI runs non-interactively, and anything that would
//!   need approval is denied by default (claude's Manual mode, gemini's
//!   headless deny rules); codex additionally gets an explicit
//!   `--sandbox read-only`. Gemini never gets `--yolo`.
//! - No MCP / project config: children run in a neutral temp directory, so
//!   project-level `.mcp.json` / `config.toml` / `GEMINI.md` are never
//!   loaded.
//! - Non-elevated: inherits the app's process token; no shell interpolation
//!   of user content (the diff rides stdin, never the command line).
//!
//! Invocation contract (instruction = last argument, diff = stdin):
//! - `claude -p --output-format text <instruction>` with the diff piped in
//!   as context (the documented `cat file | claude -p "query"` pattern).
//! - `codex exec --sandbox read-only --skip-git-repo-check <instruction>`
//!   with the diff piped in (prompt-plus-stdin: argument = instruction,
//!   piped text = context). `--skip-git-repo-check` because the neutral
//!   temp cwd is not a repo.
//! - `gemini --skip-trust -p <instruction>` with the diff piped in (stdin
//!   is prepended before the `-p` text). `--skip-trust` avoids the
//!   headless untrusted-folder refusal for the neutral cwd.
//! - `pi --print --no-tools --no-mcp --no-extensions --no-session <instruction>`
//!   with the diff piped in (piped stdin is prepended to the first prompt).
//!   `--no-tools` disables built-in, extension, custom AND MCP tools in one
//!   flag, so the read-only posture is flag-enforced rather than resting on
//!   approval defaults. Print mode writes the final text to stdout, errors
//!   to stderr, and exits nonzero on failure.
//! - `opencode run --standalone --archived <instruction>` with the diff
//!   piped in (appended after the message argument). `--standalone` runs a
//!   PRIVATE server spawned from the CLI process, so the env GitCraft sets
//!   is guaranteed to reach it; the deny-all permissions block rides
//!   `OPENCODE_CONFIG_CONTENT` (v2.6.4 dropped `OPENCODE_PERMISSION`).
//!   `--auto` is never passed.
//!
//! The wave-1 contracts were verified against the CLIs' published docs
//! (Dec 2026); the wave-2 contracts against the installed binaries' own
//! `--help` (pi 1.10.0, opencode 2.6.4) plus a live permission probe. The
//! whole module is exercised through the [`CliRunner`] seam with mocks, and
//! the argv table is data-driven so a contract drift is a one-line fix.

use crate::services::ai::{AiProvider, AiProviderType, GeneratedCommitMessage};
use async_trait::async_trait;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The instruction passed as the CLI's last argument for commit-message
/// generation: ONE LINE, quote-free, percent-free — on Windows the spawn
/// goes through `cmd /S /C`, where embedded quotes or `%` would corrupt the
/// command line. The diff itself rides stdin, so nothing large or arbitrary
/// ever touches the command line. A unit test pins this invariant.
pub const CLI_COMMIT_INSTRUCTION: &str = "Write a concise git commit message for the staged changes provided as stdin context. Use conventional commit format type(scope): description with types feat, fix, docs, style, refactor, test, chore. Keep the summary line 50 characters or less, in imperative mood, with no trailing period. If the change is simple, provide only the summary. Add a body only when the change needs explanation. Reply with the commit message text only - no code fences, no commentary.";

/// How long a CLI gets before it is stopped. Cold start plus a small-model
/// turn is comfortably inside this; anything slower is hung, not busy.
const CLI_TIMEOUT: Duration = Duration::from_secs(120);

/// Largest prompt `generate_text` will pack into the instruction argument.
/// The Windows cmd line limit is 8191 chars and the program path + flags
/// eat into it, so 6000 leaves a safe margin on every platform.
const MAX_CLI_TEXT_INPUT: usize = 6000;

/// Runs one CLI invocation: feed `stdin` to the child, return its stdout.
/// `env` carries per-CLI environment (today: OpenCode's deny-all permissions
/// block). A non-zero exit, a spawn failure or a timeout is an `Err` naming
/// the program. Tests inject a mock; production uses [`RealCliRunner`].
#[async_trait]
pub trait CliRunner: Send + Sync {
    async fn run(
        &self,
        program: &Path,
        args: &[String],
        stdin: &str,
        env: &[(&str, String)],
    ) -> Result<String, String>;
}

/// The production runner: spawns the real process with a timeout.
pub struct RealCliRunner;

#[async_trait]
impl CliRunner for RealCliRunner {
    async fn run(
        &self,
        program: &Path,
        args: &[String],
        stdin: &str,
        env: &[(&str, String)],
    ) -> Result<String, String> {
        match tokio::time::timeout(CLI_TIMEOUT, run_inner(program, args, stdin, env)).await {
            Ok(result) => result,
            Err(_) => Err(format!(
                "{} did not respond within {} seconds and was stopped.",
                program.display(),
                CLI_TIMEOUT.as_secs()
            )),
        }
    }
}

async fn run_inner(
    program: &Path,
    args: &[String],
    stdin: &str,
    env: &[(&str, String)],
) -> Result<String, String> {
    use tokio::io::{AsyncWriteExt};

    let mut cmd = build_command(program, args);
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        // An unattended run that outlives its timeout must not survive it.
        .kill_on_drop(true)
        // A CLI that is not logged in must fail, never pop a browser into
        // an unattended session.
        .env("NO_BROWSER", "1");
    for (key, value) in env {
        cmd.env(key, value);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {}: {e}", program.display()))?;

    // Write stdin from its own task so a chatty child filling the stdout
    // pipe can never deadlock against us filling the stdin pipe.
    let stdin_pipe = child.stdin.take();
    let stdin_data = stdin.to_string();
    let writer = tokio::spawn(async move {
        if let Some(mut pipe) = stdin_pipe {
            let _ = pipe.write_all(stdin_data.as_bytes()).await;
            let _ = pipe.shutdown().await;
        }
    });

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed to read {} output: {e}", program.display()))?;
    let _ = writer.await;

    if !output.status.success() {
        return Err(format!(
            "{} exited with {status}: {excerpt}",
            program.display(),
            status = output.status,
            excerpt = stderr_excerpt(&output.stderr)
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Windows npm installs are `.cmd` shims that CreateProcess cannot run
/// directly, so the spawn goes through `cmd /S /C`. `/S` makes cmd strip
/// exactly the outer quote pair Rust adds around the whole command string,
/// which leaves the inner quoting intact. Arguments must therefore be
/// quote-free and one-line (see [`CLI_COMMIT_INSTRUCTION`]).
#[cfg(windows)]
fn build_command(program: &Path, args: &[String]) -> tokio::process::Command {
    let mut line = String::new();
    line.push('"');
    line.push_str(&program.display().to_string());
    line.push('"');
    for arg in args {
        line.push(' ');
        line.push('"');
        line.push_str(arg);
        line.push('"');
    }
    let mut cmd = tokio::process::Command::new("cmd");
    cmd.args(["/S", "/C", &line]);
    cmd.current_dir(std::env::temp_dir());
    cmd
}

/// POSIX: exec the resolved binary directly, no shell anywhere.
#[cfg(not(windows))]
fn build_command(program: &Path, args: &[String]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args);
    cmd.current_dir(std::env::temp_dir());
    cmd
}

fn stderr_excerpt(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "(no stderr output)".to_string();
    }
    trimmed.chars().take(200).collect()
}

/// Find an executable named `name` on a `PATH`-style string. The separator
/// and the executable suffixes are PARAMETERS, not platform reads, so both
/// branches are unit-testable on any host: Windows passes `;` plus
/// `PATHEXT` suffixes, POSIX passes `:` with none.
pub fn find_executable_in_path(
    path_var: &str,
    name: &str,
    separator: char,
    extensions: &[&str],
) -> Option<PathBuf> {
    for dir in path_var.split(separator) {
        let dir = dir.trim();
        if dir.is_empty() {
            continue;
        }
        let mut candidates = vec![Path::new(dir).join(name)];
        for ext in extensions {
            candidates.push(Path::new(dir).join(format!("{name}{ext}")));
        }
        for candidate in candidates {
            if is_executable_candidate(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable_candidate(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| {
        path.is_file() && m.permissions().mode() & 0o111 != 0
    })
}

#[cfg(not(unix))]
fn is_executable_candidate(path: &Path) -> bool {
    path.is_file()
}

/// The real resolver: look the CLI's binary up on this machine's PATH.
pub fn cli_path_search(name: &str) -> Option<PathBuf> {
    let path = std::env::var("PATH").unwrap_or_default();
    #[cfg(windows)]
    {
        let pathext =
            std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        let extensions: Vec<&str> = pathext
            .split(';')
            .map(str::trim)
            .filter(|e| !e.is_empty())
            .collect();
        find_executable_in_path(&path, name, ';', &extensions)
    }
    #[cfg(not(windows))]
    {
        find_executable_in_path(&path, name, ':', &[])
    }
}

/// Resolves a CLI binary name to its installed path (injectable in tests).
pub type ProgramResolver = Arc<dyn Fn(&str) -> Option<PathBuf> + Send + Sync>;

/// Resolve a CLI to its installed path: a PATH lookup over the candidate
/// names (first hit wins). The OpenCode desktop-bundle fallback is NOT here —
/// it lives in CliProvider's `resolve_program` as an injectable probe, so a
/// test-built provider can seal it off instead of inheriting whatever the
/// host happens to have installed.
pub fn resolve_cli(provider_type: AiProviderType, resolve: &ProgramResolver) -> Option<PathBuf> {
    let (names, _, _) = cli_spec(provider_type);
    for name in names {
        if let Some(path) = resolve(name) {
            return Some(path);
        }
    }
    None
}

/// The OpenCode Desktop bundle location, as a pure function so a test can
/// point `LOCALAPPDATA` at a temp dir. Returns the path only when the file is
/// actually there — an empty or wrong `LOCALAPPDATA` never fabricates one.
#[cfg(windows)]
fn opencode_desktop_cli_path(local_app_data: &str) -> Option<PathBuf> {
    if local_app_data.is_empty() {
        return None;
    }
    let candidate = Path::new(local_app_data)
        .join("Programs")
        .join("ai.opencode.desktop")
        .join("opencode-cli.exe");
    candidate.is_file().then_some(candidate)
}

/// One CLI proxy provider. The per-CLI invocation table is data
/// ([`cli_spec`]), so a contract change is a one-line edit.
pub struct CliProvider {
    provider_type: AiProviderType,
    /// Static flags BEFORE the instruction argument. For gemini `-p` comes
    /// last on purpose: it consumes the instruction as its flag value.
    args: &'static [&'static str],
    /// Flag carrying a user-chosen model, placed before the instruction.
    model_flag: Option<&'static str>,
    /// Extra child env (the OpenCode deny-all permissions block; empty for
    /// every other CLI).
    env: Vec<(&'static str, String)>,
    runner: Arc<dyn CliRunner>,
    resolve: ProgramResolver,
    /// Second-stage resolution probe, consulted only after the PATH lookup
    /// misses. In production this is the OpenCode desktop-bundle location on
    /// Windows (and a constant miss everywhere else); test-built providers
    /// inject a constant miss so availability scans never depend on the host.
    desktop_bundle: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>,
}

impl CliProvider {
    pub fn new(provider_type: AiProviderType, runner: Arc<dyn CliRunner>) -> Self {
        let (_, args, model_flag) = cli_spec(provider_type);
        #[cfg(windows)]
        let desktop_bundle: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync> =
            if provider_type == AiProviderType::OpencodeCli {
                Arc::new(|| {
                    opencode_desktop_cli_path(&std::env::var("LOCALAPPDATA").unwrap_or_default())
                })
            } else {
                Arc::new(|| None)
            };
        #[cfg(not(windows))]
        let desktop_bundle: Arc<dyn Fn() -> Option<PathBuf> + Send + Sync> = Arc::new(|| None);
        Self {
            provider_type,
            args,
            model_flag,
            env: cli_env(provider_type),
            runner,
            resolve: Arc::new(cli_path_search),
            desktop_bundle,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_resolver(
        provider_type: AiProviderType,
        runner: Arc<dyn CliRunner>,
        resolve: ProgramResolver,
    ) -> Self {
        let (_, args, model_flag) = cli_spec(provider_type);
        Self {
            provider_type,
            args,
            model_flag,
            env: cli_env(provider_type),
            runner,
            resolve,
            // Seal the desktop-bundle fallback: a test must not inherit a
            // real OpenCode Desktop install from the host. The bundle's path
            // logic itself is covered by the pure-function test.
            desktop_bundle: Arc::new(|| None),
        }
    }

    /// PATH lookup first, then the injectable desktop-bundle probe.
    fn resolve_program(&self) -> Option<PathBuf> {
        if let Some(path) = resolve_cli(self.provider_type, &self.resolve) {
            return Some(path);
        }
        (self.desktop_bundle)()
    }
}

/// The invocation table: candidate binary names (PATH order; the first hit
/// wins) + static argument prefix per CLI, and the flag that carries a
/// user-chosen model (`None` = the CLI's own default answers, no model flag).
fn cli_spec(
    provider_type: AiProviderType,
) -> (
    &'static [&'static str],
    &'static [&'static str],
    Option<&'static str>,
) {
    match provider_type {
        AiProviderType::ClaudeCli => (&["claude"], &["-p", "--output-format", "text"], None),
        AiProviderType::CodexCli => (
            &["codex"],
            &["exec", "--sandbox", "read-only", "--skip-git-repo-check"],
            None,
        ),
        AiProviderType::GeminiCli => (&["gemini"], &["--skip-trust", "-p"], None),
        // pi: print mode (final assistant text on stdout, errors on stderr,
        // nonzero exit on failure); every tool class OFF in one flag, so the
        // read-only posture is flag-enforced rather than resting on approval
        // defaults; no persisted session. Piped stdin (the diff) is prepended
        // to the first prompt per the documented input table.
        AiProviderType::PiCli => (
            &["pi"],
            &[
                "--print",
                "--no-tools",
                "--no-mcp",
                "--no-extensions",
                "--no-session",
            ],
            Some("--model"),
        ),
        // opencode: headless `run` on a PRIVATE server (--standalone) so the
        // env GitCraft sets — the deny-all permissions block — is guaranteed
        // to reach it (an already-running shared background service would not
        // see our env); --archived keeps unattended runs out of the user's
        // session lists. Stdin is appended after the message argument.
        AiProviderType::OpencodeCli => (
            &["opencode", "opencode-cli"],
            &["run", "--standalone", "--archived"],
            Some("--model"),
        ),
        other => panic!("CliProvider is only constructed for CLI variants, got {other:?}"),
    }
}

/// opencode v2.6.4 dropped the `OPENCODE_PERMISSION` env var (verified
/// against the installed binary: the string is absent from it) while
/// `OPENCODE_CONFIG_CONTENT` survives — inline JSON config merged after every
/// file source (global/project/.opencode; an admin's managed config still
/// outranks it, by design). Deny every action a commit-message run has no
/// business using. `--auto` is never passed, so anything still left as `ask`
/// is auto-rejected by `run` itself.
///
/// Residual, documented: MCP tool actions are named `<server>_<tool>` and
/// cannot be enumerated portably, so a user's MCP servers are NOT denied
/// here; the neutral temp cwd keeps file tools pointed at scratch space, and
/// a live probe (Dec 2026) confirmed the shell/edit deny takes effect.
const OPENCODE_READONLY_PERMISSIONS: &str = r#"{"permissions":[{"action":"shell","resource":"*","effect":"deny"},{"action":"edit","resource":"*","effect":"deny"},{"action":"webfetch","resource":"*","effect":"deny"},{"action":"websearch","resource":"*","effect":"deny"},{"action":"task","resource":"*","effect":"deny"},{"action":"todowrite","resource":"*","effect":"deny"},{"action":"skill","resource":"*","effect":"deny"},{"action":"lsp","resource":"*","effect":"deny"},{"action":"question","resource":"*","effect":"deny"},{"action":"external_directory","resource":"*","effect":"deny"},{"action":"doom_loop","resource":"*","effect":"deny"}]}"#;

/// Extra environment for a CLI child. Only OpenCode needs one: the deny-all
/// permissions block must ride the child's env to reach its private server.
fn cli_env(provider_type: AiProviderType) -> Vec<(&'static str, String)> {
    match provider_type {
        AiProviderType::OpencodeCli => vec![(
            "OPENCODE_CONFIG_CONTENT",
            OPENCODE_READONLY_PERMISSIONS.to_string(),
        )],
        _ => Vec::new(),
    }
}

impl CliProvider {
    fn not_installed(&self) -> String {
        format!(
            "{} is not installed or not on PATH. Install it, then run it once in a \
             terminal to sign in.",
            self.provider_type.display_name()
        )
    }
}

#[async_trait]
impl AiProvider for CliProvider {
    fn provider_type(&self) -> AiProviderType {
        self.provider_type
    }

    fn name(&self) -> &str {
        self.provider_type.display_name()
    }

    /// Availability is an install check — a PATH lookup (plus the OpenCode
    /// desktop-bundle fallback), no spawn and no network, so it is cheap
    /// enough to probe on every listing. Login state is NOT probed: a
    /// logged-out CLI surfaces as a generation error, which is honest and
    /// avoids fragile per-version invocations.
    async fn is_available(&self) -> bool {
        self.resolve_program().is_some()
    }

    async fn list_models(&self) -> Result<Vec<String>, String> {
        // The CLI's own login default answers; GitCraft does not pick models.
        Ok(Vec::new())
    }

    async fn generate_commit_message(
        &self,
        diff: &str,
        model: Option<&str>,
    ) -> Result<GeneratedCommitMessage, String> {
        let program = self.resolve_program().ok_or_else(|| self.not_installed())?;
        let mut args: Vec<String> = self.args.iter().map(|s| s.to_string()).collect();
        args.extend(model_arg(self.model_flag, model).into_iter().flatten());
        args.push(CLI_COMMIT_INSTRUCTION.to_string());

        let stdout = self.runner.run(&program, &args, diff, &self.env).await?;
        parse_cli_commit_message(&stdout, self.provider_type)
    }

    async fn generate_text(
        &self,
        system_prompt: &str,
        user_prompt: &str,
        model: Option<&str>,
        _max_tokens: Option<u32>,
    ) -> Result<String, String> {
        let program = self.resolve_program().ok_or_else(|| self.not_installed())?;
        let prompt = flatten_cli_argument(&format!("{system_prompt}\n\n{user_prompt}"));
        if prompt.chars().count() > MAX_CLI_TEXT_INPUT {
            return Err(format!(
                "The {} prompt exceeds {MAX_CLI_TEXT_INPUT} characters; CLI providers \
                 carry no file handoff yet, so the request was not sent.",
                self.provider_type.display_name()
            ));
        }
        let mut args: Vec<String> = self.args.iter().map(|s| s.to_string()).collect();
        args.extend(model_arg(self.model_flag, model).into_iter().flatten());
        args.push(prompt);

        let stdout = self.runner.run(&program, &args, "", &self.env).await?;
        Ok(stdout.trim().to_string())
    }
}

/// Make an arbitrary string safe as ONE cmd.exe command-line argument:
/// collapse whitespace to single spaces and drop `"` and `%` (a `%VAR%`
/// sequence inside a quoted cmd argument still expands). The diff never
/// travels this road — it rides stdin — but `generate_text` packs user
/// content into the instruction.
fn flatten_cli_argument(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '"' | '%' | '\n' | '\r' | '\t' => ' ',
            other => other,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The model argument for a CLI that takes one, if the user configured one.
/// `"default"` is the convention for "the CLI's own default answers" — skip
/// the flag entirely rather than pass a model name that exists nowhere. The
/// value rides the cmd /S /C command line, so it goes through the same
/// flatten rule as the instruction.
fn model_arg(model_flag: Option<&'static str>, model: Option<&str>) -> Option<Vec<String>> {
    let flag = model_flag?;
    let model = model
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != "default")?;
    Some(vec![flag.to_string(), flatten_cli_argument(model)])
}

/// Parse a CLI's stdout into a structured commit message, leniently:
/// models wrap replies in code fences or prepend chatter despite the
/// instruction. First non-empty line = summary, the rest = body.
pub fn parse_cli_commit_message(
    stdout: &str,
    provider: AiProviderType,
) -> Result<GeneratedCommitMessage, String> {
    let text = strip_code_fences(stdout.trim());
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let summary = match lines.next() {
        Some(s) => s.to_string(),
        None => {
            return Err(format!(
                "{} returned an empty response. Run it once in a terminal to make \
                 sure it is signed in and working.",
                provider.display_name()
            ))
        }
    };
    let body_lines: Vec<&str> = lines.collect();
    let body = if body_lines.is_empty() {
        None
    } else {
        Some(body_lines.join("\n"))
    };
    Ok(GeneratedCommitMessage { summary, body })
}

/// Strip a surrounding code fence (```` ```lang ... ``` ````), dropping the
/// language tag line when present. Unclosed or absent fences pass through.
fn strip_code_fences(text: &str) -> &str {
    let Some(after_open) = text.strip_prefix("```") else {
        return text;
    };
    // Drop the language tag line when the first line looks like one.
    let body = match after_open.find('\n') {
        Some(nl) => {
            let first = after_open[..nl].trim();
            let looks_like_tag = !first.is_empty()
                && first.len() <= 12
                && first
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '+' || c == '#' || c == '-');
            if looks_like_tag {
                &after_open[nl + 1..]
            } else {
                after_open
            }
        }
        None => after_open,
    };
    match body.find("```") {
        Some(close) => body[..close].trim(),
        None => body.trim(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── Mock runner ────────────────────────────────────────────────────────

    /// A runner that records invocations (including env) and answers from a
    /// canned outcome.
    struct MockCliRunner {
        outcome: Result<String, String>,
        calls: std::sync::Mutex<Vec<(String, Vec<String>, String, Vec<(String, String)>)>>,
    }

    impl MockCliRunner {
        fn new(outcome: Result<String, String>) -> Arc<Self> {
            Arc::new(Self {
                outcome,
                calls: std::sync::Mutex::new(Vec::new()),
            })
        }

        fn calls(&self) -> Vec<(String, Vec<String>, String, Vec<(String, String)>)> {
            self.calls.lock().unwrap().clone()
        }
    }

    #[async_trait]
    impl CliRunner for MockCliRunner {
        async fn run(
            &self,
            program: &Path,
            args: &[String],
            stdin: &str,
            env: &[(&str, String)],
        ) -> Result<String, String> {
            self.calls.lock().unwrap().push((
                program.display().to_string(),
                args.to_vec(),
                stdin.to_string(),
                env.iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            ));
            self.outcome.clone()
        }
    }

    fn resolver_found(path: PathBuf) -> ProgramResolver {
        Arc::new(move |_name: &str| Some(path.clone()))
    }

    fn resolver_missing() -> ProgramResolver {
        Arc::new(|_name: &str| None)
    }

    /// Windows' filesystem is case-insensitive but PathBuf equality is not:
    /// a PATHEXT-ordered search returns `claude.CMD` for a file written as
    /// `claude.cmd`. Compare paths ignoring case so the tests assert the
    /// mechanism (which candidate won), not the shell's casing.
    #[cfg(windows)]
    fn same_path(found: Option<&Path>, expected: &Path) -> bool {
        found.is_some_and(|p| {
            p.display()
                .to_string()
                .eq_ignore_ascii_case(&expected.display().to_string())
        })
    }

    // ── Instruction safety ─────────────────────────────────────────────────

    #[test]
    fn instruction_is_one_line_and_cmd_safe() {
        // The Windows spawn routes the instruction through cmd /S /C: an
        // embedded quote, newline or % would corrupt or expand it.
        assert!(!CLI_COMMIT_INSTRUCTION.contains('"'));
        assert!(!CLI_COMMIT_INSTRUCTION.contains('%'));
        assert!(!CLI_COMMIT_INSTRUCTION.contains('!'));
        assert!(!CLI_COMMIT_INSTRUCTION.contains('\n'));
        assert!(!CLI_COMMIT_INSTRUCTION.contains('\r'));
        assert!(CLI_COMMIT_INSTRUCTION.len() < MAX_CLI_TEXT_INPUT);
    }

    // ── PATH lookup ────────────────────────────────────────────────────────

    #[cfg(windows)]
    #[test]
    fn finds_windows_style_shims_with_patext() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("claude.cmd"), "@echo off").unwrap();

        let found = find_executable_in_path(
            &dir.path().display().to_string(),
            "claude",
            ';',
            &[".COM", ".EXE", ".BAT", ".CMD"],
        );
        assert!(
            same_path(found.as_deref(), &dir.path().join("claude.cmd")),
            "expected the .cmd shim, got {found:?}"
        );
    }

    #[test]
    fn finds_posix_style_bare_executables() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("codex");
        std::fs::write(&bin, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        #[cfg(unix)]
        {
            let found = find_executable_in_path(&dir.path().display().to_string(), "codex", ':', &[]);
            assert_eq!(found, Some(bin));
        }
        #[cfg(not(unix))]
        {
            // The separator must not occur inside the path string: a Windows
            // path carries a ':' after the drive letter, and split(':') cuts
            // "C:\..." into "C" plus a current-drive-relative "\Users\..."
            // segment that resolves to the real temp dir only when the working
            // drive happens to be C:. That accidental match passed on dev
            // machines and went red on CI, whose checkout lives on D: (run 11:
            // 3018 passed, 1 failed -- this one; reproduced locally by running
            // the suite from a subst drive). Windows' real separator is ';',
            // and there the bare extensionless file is found because
            // is_executable_candidate is plain is_file().
            let found =
                find_executable_in_path(&dir.path().display().to_string(), "codex", ';', &[]);
            assert!(
                same_path(found.as_deref(), &bin),
                "the bare-name candidate should win, got {found:?}"
            );
        }
    }

    #[test]
    fn path_lookup_skips_empty_segments_and_missing_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let path = format!(";;{};{}", dir.path().display(), "");
        // Nothing installed anywhere on this fake PATH.
        assert_eq!(
            find_executable_in_path(&path, "gemini", ';', &[".CMD"]),
            None
        );
    }

    #[cfg(windows)]
    #[test]
    fn path_lookup_respects_extension_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("gemini.cmd"), "@echo off").unwrap();
        std::fs::write(dir.path().join("gemini.exe"), "MZ").unwrap();

        // PATHEXT order decides when both a shim and an exe exist.
        let by_ext = find_executable_in_path(
            &dir.path().display().to_string(),
            "gemini",
            ';',
            &[".CMD", ".EXE"],
        );
        assert!(
            same_path(by_ext.as_deref(), &dir.path().join("gemini.cmd")),
            "the first PATHEXT extension wins, got {by_ext:?}"
        );
    }

    // ── Output parsing ─────────────────────────────────────────────────────

    #[test]
    fn parses_a_bare_subject() {
        let msg = parse_cli_commit_message("fix: correct typo in readme", AiProviderType::ClaudeCli)
            .unwrap();
        assert_eq!(msg.summary, "fix: correct typo in readme");
        assert_eq!(msg.body, None);
    }

    #[test]
    fn parses_subject_and_body() {
        let msg =
            parse_cli_commit_message("feat: add auth\n\nImplements JWT flow.\nRotates keys.", AiProviderType::CodexCli)
                .unwrap();
        assert_eq!(msg.summary, "feat: add auth");
        assert_eq!(msg.body.as_deref(), Some("Implements JWT flow.\nRotates keys."));
    }

    #[test]
    fn strips_a_fenced_reply_and_its_language_tag() {
        let raw = "```text\nfix: fence guard\n\nBody inside.\n```";
        let msg =
            parse_cli_commit_message(raw, AiProviderType::GeminiCli).unwrap();
        assert_eq!(msg.summary, "fix: fence guard");
        assert_eq!(msg.body.as_deref(), Some("Body inside."));
    }

    #[test]
    fn an_empty_reply_names_the_login_remedy() {
        let err = parse_cli_commit_message("   \n ", AiProviderType::ClaudeCli).unwrap_err();
        assert!(err.contains("Claude Code CLI"), "{err}");
        assert!(err.contains("signed in"), "{err}");
    }

    // ── Provider behaviour through the seam ────────────────────────────────

    #[tokio::test]
    async fn commit_generation_routes_the_diff_to_stdin_and_parses_stdout() {
        let runner = MockCliRunner::new(Ok("feat: cli generated\n\nBody from CLI.".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::ClaudeCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/claude.cmd")),
        );

        let msg = provider
            .generate_commit_message("diff --git a/x b/x\n+x", None)
            .await
            .unwrap();

        assert_eq!(msg.summary, "feat: cli generated");
        assert_eq!(msg.body.as_deref(), Some("Body from CLI."));

        let calls = runner.calls();
        assert_eq!(calls.len(), 1);
        assert!(calls[0].1.starts_with(&["-p".to_string(), "--output-format".to_string(), "text".to_string()]));
        assert_eq!(
            calls[0].1.last().map(String::as_str),
            Some(CLI_COMMIT_INSTRUCTION),
            "instruction is the last argument"
        );
        assert_eq!(calls[0].2, "diff --git a/x b/x\n+x", "diff rides stdin");
    }

    #[tokio::test]
    async fn codex_gets_the_read_only_sandbox_flags() {
        let runner = MockCliRunner::new(Ok("fix: sandboxed".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::CodexCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/codex")),
        );

        provider.generate_commit_message("d", None).await.unwrap();

        let calls = runner.calls();
        let expected: Vec<String> = vec![
            "exec".to_string(),
            "--sandbox".to_string(),
            "read-only".to_string(),
            "--skip-git-repo-check".to_string(),
        ];
        assert_eq!(
            &calls[0].1[..4],
            &expected[..],
            "explicit read-only sandbox + repo-check skip"
        );
    }

    #[tokio::test]
    async fn gemini_p_takes_the_instruction_as_its_value() {
        let runner = MockCliRunner::new(Ok("chore: pinned".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::GeminiCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/gemini")),
        );

        provider.generate_commit_message("d", None).await.unwrap();

        let calls = runner.calls();
        // `-p` consumes the instruction as its flag value, so it must be
        // the LAST static flag — otherwise it would swallow "--skip-trust".
        assert_eq!(calls[0].1[0], "--skip-trust");
        assert_eq!(calls[0].1[1], "-p");
        assert_eq!(calls[0].1.len(), 3);
    }

    #[tokio::test]
    async fn an_uninstalled_cli_reports_the_install_remedy() {
        let provider =
            CliProvider::with_resolver(AiProviderType::GeminiCli, MockCliRunner::new(Ok(String::new())), resolver_missing());

        assert!(!provider.is_available().await);
        let err = provider.generate_commit_message("d", None).await.unwrap_err();
        assert!(err.contains("Gemini CLI"), "{err}");
        assert!(err.contains("PATH"), "{err}");
    }

    // ── Wave 2: pi + opencode ──────────────────────────────────────────────

    #[tokio::test]
    async fn pi_runs_print_mode_with_every_tool_class_off() {
        let runner = MockCliRunner::new(Ok("feat: pi generated".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::PiCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/pi.cmd")),
        );

        provider.generate_commit_message("d", None).await.unwrap();

        let calls = runner.calls();
        let expected: Vec<String> = [
            "--print",
            "--no-tools",
            "--no-mcp",
            "--no-extensions",
            "--no-session",
            CLI_COMMIT_INSTRUCTION,
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(
            calls[0].1, expected,
            "print mode, every tool class off, no persisted session, instruction last"
        );
        assert!(calls[0].3.is_empty(), "pi needs no extra env");
        assert_eq!(calls[0].2, "d", "diff rides stdin");
    }

    #[tokio::test]
    async fn opencode_runs_standalone_archived_with_the_deny_all_env() {
        let runner = MockCliRunner::new(Ok("fix: opencode generated".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::OpencodeCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/opencode-cli.exe")),
        );

        provider.generate_commit_message("d", None).await.unwrap();

        let calls = runner.calls();
        assert_eq!(
            &calls[0].1[..3],
            &[
                "run".to_string(),
                "--standalone".to_string(),
                "--archived".to_string()
            ],
            "headless run on a private server, session archived"
        );
        assert_eq!(
            calls[0].1.last().map(String::as_str),
            Some(CLI_COMMIT_INSTRUCTION)
        );
        assert!(
            !calls[0].1.iter().any(|a| a == "--auto"),
            "--auto would approve everything the deny block misses"
        );
        let env = &calls[0].3;
        assert_eq!(env.len(), 1, "exactly one env var rides the child");
        assert_eq!(env[0].0, "OPENCODE_CONFIG_CONTENT");
        // Pin the load-bearing denials; the full list is the constant above.
        for action in ["shell", "edit", "webfetch", "websearch", "task"] {
            assert!(
                env[0].1.contains(&format!("\"action\":\"{action}\"")),
                "{action} must be denied in the block"
            );
        }
        assert!(env[0].1.contains("\"effect\":\"deny\""));
        assert_eq!(calls[0].2, "d", "diff rides stdin");
    }

    #[tokio::test]
    async fn a_configured_model_rides_its_flag_before_the_instruction() {
        let runner = MockCliRunner::new(Ok("chore: modelled".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::PiCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/pi")),
        );

        provider
            .generate_commit_message("d", Some("anthropic/claude-x"))
            .await
            .unwrap();

        let args = &runner.calls()[0].1;
        let model_idx = args.iter().position(|a| a == "--model").expect("model flag");
        assert_eq!(args[model_idx + 1], "anthropic/claude-x");
        assert_eq!(args.last().map(String::as_str), Some(CLI_COMMIT_INSTRUCTION));
    }

    #[tokio::test]
    async fn the_default_model_convention_passes_no_flag() {
        let runner = MockCliRunner::new(Ok("chore: default".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::OpencodeCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/opencode")),
        );

        provider.generate_commit_message("d", Some("default")).await.unwrap();
        provider.generate_commit_message("d", None).await.unwrap();
        provider.generate_commit_message("d", Some("  ")).await.unwrap();

        for (_, args, _, _) in runner.calls() {
            assert!(
                !args.iter().any(|a| a == "--model"),
                "no model flag for the default convention: {args:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_model_string_is_flattened_for_cmd_safety() {
        let runner = MockCliRunner::new(Ok("x".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::PiCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/pi")),
        );

        provider
            .generate_commit_message("d", Some("pro vi\"der% model\n"))
            .await
            .unwrap();

        let args = &runner.calls()[0].1;
        let model_idx = args.iter().position(|a| a == "--model").expect("model flag");
        let model = &args[model_idx + 1];
        assert!(
            !model.contains('"') && !model.contains('%') && !model.contains('\n'),
            "flattened: {model}"
        );
        assert_eq!(model, "pro vi der model");
    }

    #[tokio::test]
    async fn opencode_resolves_either_candidate_name() {
        // A machine where only the desktop-bundle name exists on PATH.
        let resolve: ProgramResolver = Arc::new(|name: &str| {
            if name == "opencode-cli" {
                Some(PathBuf::from("/fake/opencode-cli.exe"))
            } else {
                None
            }
        });
        let provider = CliProvider::with_resolver(
            AiProviderType::OpencodeCli,
            MockCliRunner::new(Ok(String::new())),
            resolve,
        );
        assert!(provider.is_available().await);
    }

    #[cfg(windows)]
    #[test]
    fn the_desktop_bundle_fallback_needs_the_file_to_exist() {
        let dir = tempfile::tempdir().unwrap();
        // Nothing installed yet.
        assert_eq!(
            opencode_desktop_cli_path(&dir.path().display().to_string()),
            None
        );
        // The documented bundle layout.
        let bundle = dir.path().join("Programs").join("ai.opencode.desktop");
        std::fs::create_dir_all(&bundle).unwrap();
        let exe = bundle.join("opencode-cli.exe");
        std::fs::write(&exe, "MZ").unwrap();
        assert_eq!(
            opencode_desktop_cli_path(&dir.path().display().to_string()),
            Some(exe)
        );
        // An empty LOCALAPPDATA never fabricates a path.
        assert_eq!(opencode_desktop_cli_path(""), None);
    }

    #[tokio::test]
    async fn a_test_built_provider_never_inherits_the_desktop_bundle() {
        // The sealing contract: `with_resolver` injects a constant-miss
        // desktop-bundle probe, so an availability scan built this way reports
        // "not installed" even on a host that HAS OpenCode Desktop. (This is
        // what keeps the service-level availability tests host-independent.)
        let provider = CliProvider::with_resolver(
            AiProviderType::OpencodeCli,
            MockCliRunner::new(Ok(String::new())),
            resolver_missing(),
        );
        assert!(
            !provider.is_available().await,
            "a test-built provider must not find the host's desktop bundle"
        );
    }

    #[tokio::test]
    async fn a_runner_failure_propagates_with_its_message() {
        let provider = CliProvider::with_resolver(
            AiProviderType::ClaudeCli,
            MockCliRunner::new(Err("claude exited with 1: not authenticated".to_string())),
            resolver_found(PathBuf::from("/fake/claude")),
        );

        let err = provider.generate_commit_message("d", None).await.unwrap_err();
        assert!(err.contains("not authenticated"), "{err}");
    }

    #[tokio::test]
    async fn generate_text_flattens_and_length_guards() {
        let runner = MockCliRunner::new(Ok("  explained text  ".to_string()));
        let provider = CliProvider::with_resolver(
            AiProviderType::ClaudeCli,
            runner.clone(),
            resolver_found(PathBuf::from("/fake/claude")),
        );

        let out = provider
            .generate_text("system \"quoted\"", "user\ntext", None, None)
            .await
            .unwrap();
        assert_eq!(out, "explained text");
        let arg = runner.calls()[0].1.last().cloned().unwrap();
        assert!(!arg.contains('"') && !arg.contains('\n'), "flattened: {arg}");
        assert!(arg.contains("system quoted user text"), "content kept: {arg}");

        // Over the cmd-safe limit: refused before spawning anything.
        let long = "x".repeat(MAX_CLI_TEXT_INPUT + 1);
        let err = provider.generate_text("", &long, None, None).await.unwrap_err();
        assert!(err.contains(&MAX_CLI_TEXT_INPUT.to_string()), "{err}");
        assert_eq!(runner.calls().len(), 1, "the refused call never spawned");
    }

    #[test]
    fn flatten_drops_percent_and_quotes() {
        // Only the % symbols go — the word between them stays (it was never
        // a variable reference once the % markers are gone).
        assert_eq!(flatten_cli_argument("a %PATH% \"b\"\nc"), "a PATH b c");
    }
}
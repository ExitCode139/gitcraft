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
//!
//! The contracts above were verified against the CLIs' published docs
//! (Dec 2026); this machine has none of them installed, so the whole
//! module is exercised through the [`CliRunner`] seam with mocks, and the
//! argv table is data-driven so a contract drift is a one-line fix.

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
/// A non-zero exit, a spawn failure or a timeout is an `Err` naming the
/// program. Tests inject a mock; production uses [`RealCliRunner`].
#[async_trait]
pub trait CliRunner: Send + Sync {
    async fn run(&self, program: &Path, args: &[String], stdin: &str) -> Result<String, String>;
}

/// The production runner: spawns the real process with a timeout.
pub struct RealCliRunner;

#[async_trait]
impl CliRunner for RealCliRunner {
    async fn run(&self, program: &Path, args: &[String], stdin: &str) -> Result<String, String> {
        match tokio::time::timeout(CLI_TIMEOUT, run_inner(program, args, stdin)).await {
            Ok(result) => result,
            Err(_) => Err(format!(
                "{} did not respond within {} seconds and was stopped.",
                program.display(),
                CLI_TIMEOUT.as_secs()
            )),
        }
    }
}

async fn run_inner(program: &Path, args: &[String], stdin: &str) -> Result<String, String> {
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

/// One CLI proxy provider. The per-CLI invocation table is data
/// ([`cli_spec`]), so a contract change is a one-line edit.
pub struct CliProvider {
    provider_type: AiProviderType,
    binary: &'static str,
    /// Static flags BEFORE the instruction argument. For gemini `-p` comes
    /// last on purpose: it consumes the instruction as its flag value.
    args: &'static [&'static str],
    runner: Arc<dyn CliRunner>,
    resolve: ProgramResolver,
}

/// The invocation table: binary name + static argument prefix per CLI.
fn cli_spec(provider_type: AiProviderType) -> (&'static str, &'static [&'static str]) {
    match provider_type {
        AiProviderType::ClaudeCli => ("claude", &["-p", "--output-format", "text"]),
        AiProviderType::CodexCli => (
            "codex",
            &["exec", "--sandbox", "read-only", "--skip-git-repo-check"],
        ),
        AiProviderType::GeminiCli => ("gemini", &["--skip-trust", "-p"]),
        other => panic!("CliProvider is only constructed for CLI variants, got {other:?}"),
    }
}

impl CliProvider {
    pub fn new(provider_type: AiProviderType, runner: Arc<dyn CliRunner>) -> Self {
        let (binary, args) = cli_spec(provider_type);
        Self {
            provider_type,
            binary,
            args,
            runner,
            resolve: Arc::new(cli_path_search),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_resolver(
        provider_type: AiProviderType,
        runner: Arc<dyn CliRunner>,
        resolve: ProgramResolver,
    ) -> Self {
        let (binary, args) = cli_spec(provider_type);
        Self {
            provider_type,
            binary,
            args,
            runner,
            resolve,
        }
    }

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

    /// Availability is an install check — a PATH lookup, no spawn and no
    /// network, so it is cheap enough to probe on every listing. Login
    /// state is NOT probed: a logged-out CLI surfaces as a generation
    /// error, which is honest and avoids fragile per-version invocations.
    async fn is_available(&self) -> bool {
        (self.resolve)(self.binary).is_some()
    }

    async fn list_models(&self) -> Result<Vec<String>, String> {
        // The CLI's own login default answers; GitCraft does not pick models.
        Ok(Vec::new())
    }

    async fn generate_commit_message(
        &self,
        diff: &str,
        _model: Option<&str>,
    ) -> Result<GeneratedCommitMessage, String> {
        let program = (self.resolve)(self.binary).ok_or_else(|| self.not_installed())?;
        let mut args: Vec<String> = self.args.iter().map(|s| s.to_string()).collect();
        args.push(CLI_COMMIT_INSTRUCTION.to_string());

        let stdout = self.runner.run(&program, &args, diff).await?;
        parse_cli_commit_message(&stdout, self.provider_type)
    }

    async fn generate_text(
        &self,
        system_prompt: &str,
        user_prompt: &str,
        _model: Option<&str>,
        _max_tokens: Option<u32>,
    ) -> Result<String, String> {
        let program = (self.resolve)(self.binary).ok_or_else(|| self.not_installed())?;
        let prompt = flatten_cli_argument(&format!("{system_prompt}\n\n{user_prompt}"));
        if prompt.chars().count() > MAX_CLI_TEXT_INPUT {
            return Err(format!(
                "The {} prompt exceeds {MAX_CLI_TEXT_INPUT} characters; CLI providers \
                 carry no file handoff yet, so the request was not sent.",
                self.provider_type.display_name()
            ));
        }
        let mut args: Vec<String> = self.args.iter().map(|s| s.to_string()).collect();
        args.push(prompt);

        let stdout = self.runner.run(&program, &args, "").await?;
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

    /// A runner that records invocations and answers from a canned outcome.
    struct MockCliRunner {
        outcome: Result<String, String>,
        calls: std::sync::Mutex<Vec<(String, Vec<String>, String)>>,
    }

    impl MockCliRunner {
        fn new(outcome: Result<String, String>) -> Arc<Self> {
            Arc::new(Self {
                outcome,
                calls: std::sync::Mutex::new(Vec::new()),
            })
        }

        fn calls(&self) -> Vec<(String, Vec<String>, String)> {
            self.calls.lock().unwrap().clone()
        }
    }

    #[async_trait]
    impl CliRunner for MockCliRunner {
        async fn run(&self, program: &Path, args: &[String], stdin: &str) -> Result<String, String> {
            self.calls.lock().unwrap().push((
                program.display().to_string(),
                args.to_vec(),
                stdin.to_string(),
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

        let found = find_executable_in_path(&dir.path().display().to_string(), "codex", ':', &[]);
        #[cfg(unix)]
        assert_eq!(found, Some(bin));
        #[cfg(not(unix))]
        assert!(found.is_some());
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
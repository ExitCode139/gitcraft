//! Error types for GitCraft

use serde::Serialize;
use thiserror::Error;

/// Application error types
#[derive(Error, Debug)]
pub enum GitCraftError {
    #[error("Git error: {0}")]
    Git(#[from] git2::Error),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("Repository not found: {0}")]
    RepositoryNotFound(String),

    #[error("Repository not open")]
    RepositoryNotOpen,

    #[error("Invalid path: {0}")]
    InvalidPath(String),

    /// The requested file does not exist on disk. Distinct from other read
    /// failures (permissions, invalid encoding) so callers can tell "the
    /// file is GONE" from "the file exists but could not be decoded".
    #[error("File not found: {0}")]
    FileNotFound(String),

    #[error("Branch not found: {0}")]
    BranchNotFound(String),

    /// `delete_branch` without force: the branch is not fully merged into
    /// HEAD, and the frontend gates its force-delete escalation on this.
    ///
    /// Was the OperationFailed prose "Branch is not fully merged. Use force
    /// to delete anyway." — Display reproduces it byte-for-byte. The code
    /// name is the one the frontend's pass-through test had already guessed
    /// (the phantom BRANCH_NOT_MERGED in branch.service.test.ts).
    #[error("Branch is not fully merged. Use force to delete anyway.")]
    BranchNotMerged,

    #[error("Commit not found: {0}")]
    CommitNotFound(String),

    #[error("Tag not found: {0}")]
    TagNotFound(String),

    #[error("Remote not found: {0}")]
    RemoteNotFound(String),

    #[error("Operation failed: {0}")]
    OperationFailed(String),

    #[error("Authentication required")]
    AuthenticationRequired,

    /// The provider credential this command family needs was never saved.
    ///
    /// Distinct from OperationFailed so the frontend can classify its
    /// no-credential states (the Connect / Reconnect affordances) on the
    /// code instead of matching the message prose. The payload is the
    /// provider label; Display reproduces the historical prose strings
    /// byte-for-byte ("GitHub token not configured" etc.). Bitbucket's
    /// emitter historically said "credentials" where the others said
    /// "token"; nothing displayed that byte and nothing pinned it, so the
    /// family reads uniformly now — and the picker's prose match, which had
    /// been missing Bitbucket, closes the gap (R-D6-8).
    #[error("{provider} token not configured")]
    CredentialNotConfigured { provider: String },

    #[error("Merge conflict")]
    MergeConflict,

    #[error("Rebase in progress")]
    RebaseInProgress,

    #[error("Rebase conflict")]
    RebaseConflict,

    /// The rebase advanced but stopped again at the next `edit`/`break` line.
    ///
    /// Distinct from RebaseConflict: nothing needs resolving, and distinct
    /// from a plain failure, because the remedy (amend the commit) lives
    /// outside the conflict dialog — so the dialog must CLOSE rather than stay
    /// open offering a retry it cannot help with.
    #[error("Rebase paused")]
    RebasePaused,

    #[error("Cherry-pick conflict")]
    CherryPickConflict,

    #[error("Cherry-pick in progress")]
    CherryPickInProgress,

    #[error("Revert conflict")]
    RevertConflict,

    #[error("Revert in progress")]
    RevertInProgress,

    #[error("Invalid reference")]
    InvalidReference,

    /// `git describe` ran fine but found no tag reachable from the target.
    ///
    /// Distinct from OperationFailed: in a repository that has not been
    /// tagged yet this is the ordinary answer for every commit in it, not a
    /// fault, so the UI shows an empty state instead of an error.
    #[error("No tags reachable from {0}")]
    NoTagsReachable(String),

    #[error("{0}")]
    Custom(String),

    #[error("OAuth error: {0}")]
    OAuth(String),

    #[error("Operation timed out: {0}")]
    OperationTimeout(String),

    /// Timed out AFTER the operation had already changed the repository — a
    /// pull whose fetch succeeded (remote-tracking refs and FETCH_HEAD are
    /// written) and only then hit its deadline guard.
    ///
    /// Reported to the frontend exactly like `OperationTimeout` (same code,
    /// same message). It exists only so `await_remote_task` can tell it from a
    /// transfer the deadline aborted before anything was written: the aborted
    /// transfer is the outcome the caller was already told about and is
    /// suppressed, while this one changed the repository and must still reach
    /// the late reporter so the UI refreshes.
    #[error("Operation timed out: {0}")]
    OperationTimeoutAfterChange(String),

    #[error("Operation cancelled")]
    OperationCancelled,

    /// A network operation was refused by the user's own security settings —
    /// offline mode, or a remote allowlist that does not cover the host.
    ///
    /// Serialized with the code `BLOCKED`, which is the code the frontend's own
    /// gate already returns for a refusal (`isNetworkGateRefusal` in
    /// `src/services/git.service.ts`). Reusing it means a call site that was
    /// already written to stay quiet about its own refusal stays quiet about
    /// this one too, instead of growing a second error message for the same
    /// event.
    #[error("{0}")]
    NetworkBlocked(String),

    /// A fetch/pull/push is already running against this repository.
    ///
    /// Distinct from OperationFailed so the UI can present it as "wait and
    /// retry" rather than as a git failure: nothing went wrong, the work
    /// simply has not finished yet. It is reachable specifically AFTER a
    /// network timeout, when the abandoned blocking task is still live —
    /// see services/remote_ops.rs.
    #[error("{0}")]
    RemoteOperationInFlight(String),

    /// `git worktree remove` refused because the worktree still holds
    /// working-tree state; git says so in stderr ("... contains modified or
    /// untracked files ...") and the frontend offers the --force escalation.
    ///
    /// Carries git's stderr verbatim (Display is transparent) because the
    /// message is still shown on plain failure. Classification lives in the
    /// remove_worktree command, not the shared run_git_command helper (six
    /// commands use it; only removal has this state). LC_ALL=C stays: the
    /// stderr is still pinned by tests — now an internal stability contract
    /// rather than a frontend prose contract (R-D6-1).
    #[error("{0}")]
    WorktreeDirty(String),
}

impl GitCraftError {
    /// The stable code this error rides the IPC boundary with.
    ///
    /// The SINGLE mapping: `From<GitCraftError> for ErrorResponse` and the
    /// `Serialize` impl both call this, so the code can no longer drift
    /// between the two. It had been hand-copied twice — the same 31 arms in
    /// both impls — until D6 collapsed it (R-D6-4).
    fn error_code(&self) -> &'static str {
        match self {
            GitCraftError::Git(_) => "GIT_ERROR",
            GitCraftError::Io(_) => "IO_ERROR",
            GitCraftError::Database(_) => "DB_ERROR",
            GitCraftError::Serialization(_) => "SERIALIZATION_ERROR",
            GitCraftError::RepositoryNotFound(_) => "REPO_NOT_FOUND",
            GitCraftError::RepositoryNotOpen => "REPO_NOT_OPEN",
            GitCraftError::InvalidPath(_) => "INVALID_PATH",
            GitCraftError::FileNotFound(_) => "FILE_NOT_FOUND",
            GitCraftError::BranchNotFound(_) => "BRANCH_NOT_FOUND",
            GitCraftError::BranchNotMerged => "BRANCH_NOT_MERGED",
            GitCraftError::CommitNotFound(_) => "COMMIT_NOT_FOUND",
            GitCraftError::TagNotFound(_) => "TAG_NOT_FOUND",
            GitCraftError::RemoteNotFound(_) => "REMOTE_NOT_FOUND",
            GitCraftError::OperationFailed(_) => "OPERATION_FAILED",
            GitCraftError::AuthenticationRequired => "AUTH_REQUIRED",
            GitCraftError::CredentialNotConfigured { .. } => "NO_CREDENTIAL",
            GitCraftError::MergeConflict => "MERGE_CONFLICT",
            GitCraftError::RebaseInProgress => "REBASE_IN_PROGRESS",
            GitCraftError::RebaseConflict => "REBASE_CONFLICT",
            GitCraftError::RebasePaused => "REBASE_PAUSED",
            GitCraftError::CherryPickConflict => "CHERRY_PICK_CONFLICT",
            GitCraftError::CherryPickInProgress => "CHERRY_PICK_IN_PROGRESS",
            GitCraftError::RevertConflict => "REVERT_CONFLICT",
            GitCraftError::RevertInProgress => "REVERT_IN_PROGRESS",
            GitCraftError::InvalidReference => "INVALID_REFERENCE",
            GitCraftError::NoTagsReachable(_) => "NO_TAGS_REACHABLE",
            GitCraftError::Custom(_) => "CUSTOM_ERROR",
            GitCraftError::OAuth(_) => "OAUTH_ERROR",
            GitCraftError::OperationTimeout(_) => "OPERATION_TIMEOUT",
            // Deliberately the SAME code: to the frontend this is a timeout
            // like any other. The distinction is internal to await_remote_task.
            GitCraftError::OperationTimeoutAfterChange(_) => "OPERATION_TIMEOUT",
            GitCraftError::OperationCancelled => "OPERATION_CANCELLED",
            GitCraftError::NetworkBlocked(_) => "BLOCKED",
            GitCraftError::RemoteOperationInFlight(_) => "REMOTE_OPERATION_IN_FLIGHT",
            GitCraftError::WorktreeDirty(_) => "WORKTREE_DIRTY",
        }
    }
}

/// Serializable error response for IPC
#[derive(Serialize, Debug)]
pub struct ErrorResponse {
    pub code: String,
    pub message: String,
    pub details: Option<String>,
}

impl From<GitCraftError> for ErrorResponse {
    fn from(error: GitCraftError) -> Self {
        ErrorResponse {
            code: error.error_code().to_string(),
            message: error.to_string(),
            details: None,
        }
    }
}

// Implement conversion to make errors work with Tauri commands
impl serde::Serialize for GitCraftError {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let response = ErrorResponse {
            code: self.error_code().to_string(),
            message: self.to_string(),
            details: None,
        };
        response.serialize(serializer)
    }
}

/// Result type alias for GitCraft operations
pub type Result<T> = std::result::Result<T, GitCraftError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_not_configured_codes_and_reproduces_each_provider_prose() {
        for (provider, expected) in [
            ("GitHub", "GitHub token not configured"),
            ("GitLab", "GitLab token not configured"),
            ("Azure DevOps", "Azure DevOps token not configured"),
            ("Bitbucket", "Bitbucket token not configured"),
        ] {
            let err = GitCraftError::CredentialNotConfigured { provider: provider.to_string() };
            assert_eq!(err.to_string(), expected);
            assert_eq!(ErrorResponse::from(err).code, "NO_CREDENTIAL");
        }
    }

    #[test]
    fn branch_not_merged_codes_and_displays_verbatim() {
        let err = GitCraftError::BranchNotMerged;
        assert_eq!(err.to_string(), "Branch is not fully merged. Use force to delete anyway.");
        assert_eq!(ErrorResponse::from(err).code, "BRANCH_NOT_MERGED");
    }

    #[test]
    fn worktree_dirty_codes_and_displays_transparent() {
        let stderr = "fatal: 'wt' contains modified or untracked files, use --force to delete it";
        let err = GitCraftError::WorktreeDirty(stderr.to_string());
        assert_eq!(err.to_string(), stderr);
        assert_eq!(ErrorResponse::from(err).code, "WORKTREE_DIRTY");
    }

    #[test]
    fn serialize_impl_agrees_with_the_from_mapping() {
        let pairs: Vec<(GitCraftError, &str, &str)> = vec![
            (
                GitCraftError::CredentialNotConfigured { provider: "GitLab".to_string() },
                "NO_CREDENTIAL",
                "GitLab token not configured",
            ),
            (GitCraftError::BranchNotMerged, "BRANCH_NOT_MERGED", "Branch is not fully merged. Use force to delete anyway."),
            (GitCraftError::WorktreeDirty("dirty".to_string()), "WORKTREE_DIRTY", "dirty"),
        ];
        for (err, code, message) in pairs {
            let value = serde_json::to_value(&err).unwrap();
            assert_eq!(value["code"], code);
            assert_eq!(value["message"], message);
            assert_eq!(value["details"], serde_json::Value::Null);
        }
    }
}

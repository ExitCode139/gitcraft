//! AI provider implementations

mod anthropic;
mod cli;
mod gemini;
mod github_copilot;
mod ollama;
mod openai_compatible;

pub use anthropic::AnthropicProvider;
pub use cli::{CliProvider, CliRunner, ProgramResolver, RealCliRunner};
pub use gemini::GeminiProvider;
pub use github_copilot::GithubCopilotProvider;
pub use ollama::OllamaProvider;
pub use openai_compatible::OpenAiCompatibleProvider;
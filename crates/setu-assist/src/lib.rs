//! The assistant for Setu: opt-in, off by default, bring your own model.
//!
//! - [`config`]: which model to talk to (an OpenAI-compatible API such as
//!   OpenAI, Ollama or LM Studio, or Anthropic's), checked so keys and
//!   terminal output only cross a network over HTTPS. The API key is kept
//!   in the vault, never in the settings file.
//! - [`scrub`]: what is taken out before anything is sent: secrets, private
//!   keys, and (on by default) host names and IP addresses.
//! - [`prompt`] and [`stream`]: the request for each protocol and reading
//!   the streamed answer.
//! - [`http`]: one HTTPS request per question, no redirects.
//! - [`suggest`]: the commands in an answer, each labelled "only reads",
//!   "makes changes" or "can destroy data". Nothing is ever run: the
//!   window offers Insert (typed without Enter) and Copy.

pub mod config;
pub mod http;
pub mod prompt;
pub mod request;
pub mod scrub;
pub mod stream;
pub mod suggest;

pub use config::{Endpoint, Kind, Provider, Settings, Store};
pub use prompt::{Role, Turn};
pub use request::{prepare, Context, InTurn};
pub use scrub::{Alias, Scrubber};
pub use suggest::{commands, Risk, Suggestion};

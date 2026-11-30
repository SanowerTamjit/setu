//! Setu packs: bundles of data that add to Setu (today, snippets).
//!
//! - [`manifest`]: the pack manifest, format 1, and its checks.
//! - [`package`]: signed packages (`.setupack`), Ed25519, and publisher keys.
//! - [`store`]: installed packs, with the publisher pinned on first install.
//! - [`link`]: `setu://install` links that point at a signed pack.
//!
//! Packs hold data only: nothing in a pack runs. A snippet is typed into a
//! terminal without pressing Enter.

pub mod link;
pub mod manifest;
pub mod package;
pub mod store;

pub use manifest::{parse, Manifest, Snippet};
pub use package::{open, Opened, PublisherKey, SigningKeyFile};
pub use store::{Inspected, Installed, Store};

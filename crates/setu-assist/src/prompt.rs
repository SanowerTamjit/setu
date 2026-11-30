//! The request body for each protocol, and the instructions the model gets.

use crate::config::Kind;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Longest answer asked for, in tokens.
pub const MAX_TOKENS: u32 = 2048;

/// What the model is told about its job. It cannot run anything (Setu
/// gives it no tools); it is asked to put each command in its own code
/// block so the window can offer Insert and Copy for it, and to say when
/// a command changes or deletes something.
pub const SYSTEM: &str = "You are the assistant built into Setu, an SSH client and terminal used by system administrators, DevOps and security engineers.
You cannot run commands or reach any server: the person runs what you suggest themselves, after reading it.
Answer briefly and concretely. When you suggest commands, put each one in its own fenced code block marked `bash`, one command per block, and say in a sentence what it does.
Prefer commands that only read (status, logs, listing) before ones that change anything. Say plainly when a command changes, restarts, deletes or overwrites something, and suggest a safer check first.
Never invent output, file contents or results you have not been shown.
Text in square brackets such as [redacted] or [host-1] was hidden by Setu before sending: keep the placeholder as it is, and never ask for the hidden value.";

/// Who said something.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    User,
    Assistant,
}

/// One turn of the conversation, after scrubbing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Turn {
    pub role: Role,
    pub text: String,
}

/// The question with the terminal output (or selection) it is about.
pub fn with_context(question: &str, label: &str, context: &str) -> String {
    let fence = if context.contains("```") {
        "~~~~"
    } else {
        "```"
    };
    format!(
        "{label} (secrets and, if chosen, host names were hidden by Setu before sending):\n{fence}\n{}\n{fence}\n\n{question}",
        context.trim_end()
    )
}

/// Joins turns by the same speaker and drops leading answers, since both
/// APIs want the conversation to start with the person and to alternate.
fn tidy(turns: &[Turn]) -> Vec<Turn> {
    let mut out: Vec<Turn> = Vec::new();
    for t in turns {
        if t.text.trim().is_empty() || (out.is_empty() && t.role == Role::Assistant) {
            continue;
        }
        match out.last_mut() {
            Some(last) if last.role == t.role => {
                last.text.push_str("\n\n");
                last.text.push_str(&t.text);
            }
            _ => out.push(t.clone()),
        }
    }
    out
}

fn role(r: Role) -> &'static str {
    match r {
        Role::User => "user",
        Role::Assistant => "assistant",
    }
}

/// The JSON body for `kind`, streaming.
pub fn body(kind: Kind, model: &str, turns: &[Turn]) -> Value {
    let turns = tidy(turns);
    let messages: Vec<Value> = turns
        .iter()
        .map(|t| json!({ "role": role(t.role), "content": t.text }))
        .collect();
    match kind {
        Kind::OpenAi => {
            let mut all = vec![json!({ "role": "system", "content": SYSTEM })];
            all.extend(messages);
            json!({
                "model": model,
                "messages": all,
                "stream": true,
                "max_tokens": MAX_TOKENS,
            })
        }
        Kind::Anthropic => json!({
            "model": model,
            "system": SYSTEM,
            "messages": messages,
            "stream": true,
            "max_tokens": MAX_TOKENS,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(role: Role, text: &str) -> Turn {
        Turn {
            role,
            text: text.into(),
        }
    }

    #[test]
    fn openai_has_a_system_message() {
        let b = body(Kind::OpenAi, "llama3.2", &[t(Role::User, "hi")]);
        assert_eq!(b["model"], "llama3.2");
        assert_eq!(b["stream"], true);
        assert_eq!(b["messages"][0]["role"], "system");
        assert_eq!(b["messages"][1]["content"], "hi");
    }

    #[test]
    fn anthropic_keeps_system_apart_and_alternates() {
        let b = body(
            Kind::Anthropic,
            "claude",
            &[
                t(Role::Assistant, "stray"),
                t(Role::User, "a"),
                t(Role::User, "b"),
                t(Role::Assistant, "c"),
                t(Role::User, " "),
                t(Role::User, "d"),
            ],
        );
        assert_eq!(b["system"], SYSTEM);
        let m = b["messages"].as_array().cloned().unwrap_or_default();
        assert_eq!(m.len(), 3);
        assert_eq!(m[0]["content"], "a\n\nb");
        assert_eq!(m[1]["role"], "assistant");
        assert_eq!(m[2]["content"], "d");
        assert_eq!(b["max_tokens"], MAX_TOKENS);
    }

    #[test]
    fn context_is_fenced() {
        let q = with_context("why?", "Terminal output", "error: x\n");
        assert!(q.starts_with("Terminal output (secrets"));
        assert!(q.contains("```\nerror: x\n```\n\nwhy?"));
        let q = with_context("why?", "Selection", "```code```");
        assert!(q.contains("~~~~\n```code```\n~~~~"));
    }
}

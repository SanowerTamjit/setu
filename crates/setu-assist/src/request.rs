//! Turns what the window sends into the turns sent to the model: checked,
//! capped and scrubbed. The window's copy is never trusted to have been
//! scrubbed already.

use crate::prompt::{with_context, Role, Turn};
use crate::scrub::Scrubber;
use serde::Deserialize;

/// Longest question.
pub const MAX_QUESTION: usize = 8_000;
/// Most terminal output sent with one question; longer output keeps its
/// end (where the error usually is).
pub const MAX_CONTEXT: usize = 48_000;
/// Most earlier turns sent.
pub const MAX_TURNS: usize = 40;
/// Most characters of conversation sent in all; older turns go first.
pub const MAX_TOTAL: usize = 120_000;

/// Terminal output or a selection that a question is about.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Context {
    /// e.g. "Terminal output from web1" or "Selected text".
    pub label: String,
    pub text: String,
}

/// One turn as the window has it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct InTurn {
    pub role: Role,
    pub text: String,
    #[serde(default)]
    pub context: Option<Context>,
}

/// The last `max` bytes of `s`, cut at a line start when there is one.
fn tail(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    let cut = &s[start..];
    let cut = cut.find('\n').map(|i| &cut[i + 1..]).unwrap_or(cut);
    format!("[… earlier output left out]\n{cut}")
}

fn head(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn label(s: &str) -> String {
    let l = setu_server::field(s, 80);
    if l.is_empty() {
        "Terminal output".into()
    } else {
        l
    }
}

/// Checks and scrubs `turns`; the last one must be the person's question.
pub fn prepare(turns: &[InTurn], scrubber: &mut Scrubber) -> Result<Vec<Turn>, String> {
    let last = turns.last().ok_or("ask a question first")?;
    if last.role != Role::User || last.text.trim().is_empty() && last.context.is_none() {
        return Err("ask a question first".into());
    }
    if last.text.len() > MAX_QUESTION {
        return Err(format!(
            "the question is too long (at most {MAX_QUESTION} characters; attach long output as context instead)"
        ));
    }
    // Newest first, until the budget is spent; the question always goes.
    let mut keep = 0usize;
    let mut total = 0usize;
    for t in turns.iter().rev().take(MAX_TURNS) {
        let size = t.text.len().min(MAX_QUESTION * 2)
            + t.context
                .as_ref()
                .map_or(0, |c| c.text.len().min(MAX_CONTEXT));
        if keep > 0 && total + size > MAX_TOTAL {
            break;
        }
        total += size;
        keep += 1;
    }
    // Scrubbed oldest first, so placeholders are numbered in reading order.
    let mut out = Vec::with_capacity(keep);
    for t in &turns[turns.len() - keep..] {
        let question = scrubber.scrub(head(t.text.trim(), MAX_QUESTION * 2));
        let text = match &t.context {
            Some(c) if t.role == Role::User && !c.text.trim().is_empty() => {
                let label = scrubber.scrub(&label(&c.label));
                let ctx = scrubber.scrub(&tail(&c.text, MAX_CONTEXT));
                let q = if question.is_empty() {
                    "Explain this. If something failed, say why and what to check next.".to_string()
                } else {
                    question
                };
                with_context(&q, &label, &ctx)
            }
            _ => question,
        };
        out.push(Turn { role: t.role, text });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(text: &str) -> InTurn {
        InTurn {
            role: Role::User,
            text: text.into(),
            context: None,
        }
    }

    #[test]
    fn everything_is_scrubbed() {
        let mut s = Scrubber::new(true, ["web1".to_string()]);
        let turns = vec![
            user("my DB_PASSWORD=hunter2 fails on web1"),
            InTurn {
                role: Role::Assistant,
                text: "Run `ssh web1`".into(),
                context: None,
            },
            InTurn {
                role: Role::User,
                text: "".into(),
                context: Some(Context {
                    label: "Terminal output from web1".into(),
                    text: "error: token=abc123 at 10.1.2.3\n".into(),
                }),
            },
        ];
        let out = prepare(&turns, &mut s).expect("ok");
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].text, "my DB_PASSWORD=[redacted] fails on [host-1]");
        assert_eq!(out[1].text, "Run `ssh [host-1]`");
        assert!(out[2]
            .text
            .starts_with("Terminal output from [host-1] (secrets"));
        assert!(out[2].text.contains("error: token=[redacted] at [host-2]"));
        assert!(out[2]
            .text
            .ends_with("Explain this. If something failed, say why and what to check next."));
        let all: String = out.iter().map(|t| t.text.clone()).collect();
        assert!(!all.contains("hunter2") && !all.contains("abc123") && !all.contains("web1"));
    }

    #[test]
    fn the_question_must_come_last() {
        let mut s = Scrubber::default();
        assert!(prepare(&[], &mut s).is_err());
        let answer = InTurn {
            role: Role::Assistant,
            text: "x".into(),
            context: None,
        };
        assert!(prepare(&[answer], &mut s).is_err());
        assert!(prepare(&[user("  ")], &mut s).is_err());
        assert!(prepare(&[user(&"x".repeat(MAX_QUESTION + 1))], &mut s).is_err());
    }

    #[test]
    fn long_output_keeps_its_end_and_old_turns_go() {
        let mut s = Scrubber::default();
        let long: String = (0..20_000).map(|i| format!("line {i}\n")).collect();
        let turns = vec![InTurn {
            role: Role::User,
            text: "why".into(),
            context: Some(Context {
                label: "Terminal output".into(),
                text: long,
            }),
        }];
        let out = prepare(&turns, &mut s).expect("ok");
        assert!(out[0].text.len() < MAX_CONTEXT + 500);
        assert!(out[0].text.contains("[… earlier output left out]\nline "));
        assert!(out[0].text.contains("line 19999\n"));

        let big = "y".repeat(MAX_QUESTION);
        let many: Vec<InTurn> = (0..60).map(|_| user(&big)).collect();
        let out = prepare(&many, &mut s).expect("ok");
        assert!(out.len() <= MAX_TOTAL / MAX_QUESTION);
    }
}

//! Reading a streamed answer: server-sent events, and the text in each
//! protocol's events.

use crate::config::Kind;
use serde_json::Value;

/// Longest single event line kept; a server sending more is cut off.
const MAX_LINE: usize = 1 << 20;

/// One server-sent event.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Event {
    pub event: Option<String>,
    pub data: String,
}

/// Splits a byte stream into events (`text/event-stream`).
#[derive(Debug, Default)]
pub struct SseParser {
    line: Vec<u8>,
    current: Event,
    has_data: bool,
}

impl SseParser {
    /// Feeds bytes; returns the events completed by them.
    pub fn push(&mut self, bytes: &[u8]) -> Vec<Event> {
        let mut out = Vec::new();
        for &b in bytes {
            if b == b'\n' {
                let line = std::mem::take(&mut self.line);
                let line = String::from_utf8_lossy(&line);
                let line = line.strip_suffix('\r').unwrap_or(&line);
                self.line_done(line, &mut out);
            } else if self.line.len() < MAX_LINE {
                self.line.push(b);
            }
        }
        out
    }

    /// Ends the stream: an event without its blank line still counts.
    pub fn finish(&mut self) -> Vec<Event> {
        let mut out = Vec::new();
        if !self.line.is_empty() {
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.line)).into_owned();
            self.line_done(&line, &mut out);
        }
        self.line_done("", &mut out);
        out
    }

    fn line_done(&mut self, line: &str, out: &mut Vec<Event>) {
        if line.is_empty() {
            if self.has_data || self.current.event.is_some() {
                out.push(std::mem::take(&mut self.current));
            }
            self.has_data = false;
            return;
        }
        if line.starts_with(':') {
            return;
        }
        let (field, value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => self.current.event = Some(value.to_string()),
            "data" => {
                if self.has_data {
                    self.current.data.push('\n');
                }
                self.current.data.push_str(value);
                self.has_data = true;
            }
            _ => {}
        }
    }
}

/// What one event means.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delta {
    Text(String),
    /// The answer is complete.
    Done,
    /// The server reported an error inside the stream.
    Error(String),
    /// Nothing to show (a ping, the start of a message…).
    Nothing,
}

/// The message in an error body, `{"error": {"message": …}}` or
/// `{"error": "…"}` or `{"message": …}`.
pub fn error_message(v: &Value) -> Option<String> {
    let e = v.get("error").unwrap_or(v);
    e.get("message")
        .and_then(Value::as_str)
        .or_else(|| e.as_str())
        .map(str::to_string)
}

/// Reads the text out of one event.
pub fn decode(kind: Kind, ev: &Event) -> Delta {
    if kind == Kind::OpenAi && ev.data.trim() == "[DONE]" {
        return Delta::Done;
    }
    let Ok(v) = serde_json::from_str::<Value>(&ev.data) else {
        return Delta::Nothing;
    };
    match kind {
        Kind::OpenAi => {
            if v.get("error").is_some() {
                return Delta::Error(
                    error_message(&v).unwrap_or_else(|| "the model failed".into()),
                );
            }
            let choice = &v["choices"][0];
            if let Some(t) = choice["delta"]["content"].as_str() {
                if !t.is_empty() {
                    return Delta::Text(t.to_string());
                }
            }
            Delta::Nothing
        }
        Kind::Anthropic => match v["type"].as_str().unwrap_or_default() {
            "content_block_delta" => match v["delta"]["text"].as_str() {
                Some(t) if !t.is_empty() => Delta::Text(t.to_string()),
                _ => Delta::Nothing,
            },
            "message_stop" => Delta::Done,
            "error" => Delta::Error(error_message(&v).unwrap_or_else(|| "the model failed".into())),
            _ => Delta::Nothing,
        },
    }
}

/// The text of a whole (not streamed) answer, for servers that ignore
/// `"stream": true`.
pub fn whole(kind: Kind, v: &Value) -> Option<String> {
    match kind {
        Kind::OpenAi => v["choices"][0]["message"]["content"]
            .as_str()
            .map(str::to_string),
        Kind::Anthropic => {
            let parts: Vec<&str> = v["content"]
                .as_array()?
                .iter()
                .filter_map(|b| b["text"].as_str())
                .collect();
            Some(parts.concat())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_split_across_reads() {
        let mut p = SseParser::default();
        assert!(p.push(b"data: {\"a\"").is_empty());
        let evs = p.push(b":1}\r\n\r\n: ping\n\nevent: x\ndata: one\ndata: two\n\n");
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].data, "{\"a\":1}");
        assert_eq!(evs[1].event.as_deref(), Some("x"));
        assert_eq!(evs[1].data, "one\ntwo");
        assert!(p.push(b"data: last").is_empty());
        assert_eq!(p.finish()[0].data, "last");
    }

    fn ev(data: &str) -> Event {
        Event {
            event: None,
            data: data.into(),
        }
    }

    #[test]
    fn openai_deltas() {
        let k = Kind::OpenAi;
        assert_eq!(
            decode(k, &ev(r#"{"choices":[{"delta":{"content":"Hi"}}]}"#)),
            Delta::Text("Hi".into())
        );
        assert_eq!(
            decode(k, &ev(r#"{"choices":[{"delta":{"role":"assistant"}}]}"#)),
            Delta::Nothing
        );
        assert_eq!(decode(k, &ev("[DONE]")), Delta::Done);
        assert_eq!(
            decode(k, &ev(r#"{"error":{"message":"model not found"}}"#)),
            Delta::Error("model not found".into())
        );
    }

    #[test]
    fn anthropic_deltas() {
        let k = Kind::Anthropic;
        assert_eq!(
            decode(
                k,
                &ev(
                    r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}"#
                )
            ),
            Delta::Text("Hi".into())
        );
        assert_eq!(decode(k, &ev(r#"{"type":"ping"}"#)), Delta::Nothing);
        assert_eq!(decode(k, &ev(r#"{"type":"message_stop"}"#)), Delta::Done);
        assert_eq!(
            decode(
                k,
                &ev(
                    r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#
                )
            ),
            Delta::Error("Overloaded".into())
        );
    }

    #[test]
    fn whole_answers() {
        let v: Value = serde_json::from_str(r#"{"choices":[{"message":{"content":"ok"}}]}"#)
            .unwrap_or_default();
        assert_eq!(whole(Kind::OpenAi, &v).as_deref(), Some("ok"));
        let v: Value = serde_json::from_str(
            r#"{"content":[{"type":"text","text":"o"},{"type":"text","text":"k"}]}"#,
        )
        .unwrap_or_default();
        assert_eq!(whole(Kind::Anthropic, &v).as_deref(), Some("ok"));
        let v: Value = serde_json::from_str(r#"{"error":"bad key"}"#).unwrap_or_default();
        assert_eq!(error_message(&v).as_deref(), Some("bad key"));
    }
}

//! Sends a request to the model and streams the answer back.
//!
//! One HTTP/1.1 POST per question, over TLS checked against the system's
//! trusted roots (plain HTTP only for a model on this computer, see
//! [`crate::config::Provider::endpoint`]). Redirects are not followed, so
//! a request (and its key) only ever goes to the address the person set.
//! The key travels in a header marked sensitive and is removed from any
//! error text the server sends back.

use crate::config::{Endpoint, Kind};
use crate::stream::{decode, error_message, whole, Delta, SseParser};
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::header::{HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, USER_AGENT};
use hyper::Request;
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use zeroize::Zeroizing;

/// Longest wait for the connection (and TLS) to be made.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Longest wait for the first byte and between two pieces of the answer
/// (a local model on a slow computer can take a while to start).
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(180);
/// Most bytes read from one answer.
pub const MAX_ANSWER: usize = 4 << 20;
/// Most bytes of an error body read.
const MAX_ERROR: usize = 16 << 10;
/// Longest API key accepted.
pub const MAX_KEY: usize = 512;
/// The Messages API version Setu speaks.
pub const ANTHROPIC_VERSION: &str = "2023-06-01";

/// Checks an API key the window sent: printable, one word, not too long.
pub fn check_key(key: &str) -> Result<&str, String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("enter the API key".into());
    }
    if key.len() > MAX_KEY || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err("that does not look like an API key (one word, no spaces)".into());
    }
    Ok(key)
}

fn tls_config() -> Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    Arc::clone(CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let roots = setu_net::tls::system_roots();
        let mut config = match rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
        {
            Ok(b) => b.with_root_certificates(roots).with_no_client_auth(),
            // ring always supports the default versions; fall back to the
            // process default rather than panic.
            Err(_) => rustls::ClientConfig::builder()
                .with_root_certificates(setu_net::tls::system_roots())
                .with_no_client_auth(),
        };
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Arc::new(config)
    }))
}

/// Error text from the server, made safe to show: one line, short, with
/// the key and anything shaped like a token masked.
fn clean_error(text: &str, key: Option<&str>) -> String {
    let mut t = setu_server::field(text, 300);
    if let Some(k) = key.filter(|k| k.len() >= 4) {
        t = t.replace(k, setu_memory::redact::MASK);
    }
    crate::scrub::tokens(&t)
}

/// Sends `body` to `endpoint` and calls `on_text` with each piece of the
/// answer as it arrives. Returns when the answer is complete.
pub async fn ask(
    endpoint: &Endpoint,
    key: Option<&str>,
    body: &serde_json::Value,
    on_text: impl FnMut(&str),
) -> Result<(), String> {
    let host = endpoint.host.trim_start_matches('[').trim_end_matches(']');
    let place = format!("{}:{}", endpoint.host, endpoint.port);
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, endpoint.port)))
        .await
        .map_err(|_| format!("{place} did not answer in time"))?
        .map_err(|e| format!("could not reach {place}: {e}"))?;
    let _ = tcp.set_nodelay(true);
    if endpoint.tls {
        let name = ServerName::try_from(host.to_string())
            .map_err(|_| format!("{host:?} is not a valid server name"))?;
        let connector = tokio_rustls::TlsConnector::from(tls_config());
        let tls = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(name, tcp))
            .await
            .map_err(|_| format!("{place} did not finish the secure connection in time"))?
            .map_err(|e| format!("secure connection to {place} failed: {e}"))?;
        exchange(tls, endpoint, key, body, on_text).await
    } else {
        exchange(tcp, endpoint, key, body, on_text).await
    }
}

async fn exchange<IO>(
    io: IO,
    endpoint: &Endpoint,
    key: Option<&str>,
    body: &serde_json::Value,
    mut on_text: impl FnMut(&str),
) -> Result<(), String>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(io))
        .await
        .map_err(|e| format!("could not talk to the model's server: {e}"))?;
    let driver = tokio::spawn(async move {
        let _ = conn.await;
    });
    let result = async {
        let default_port = if endpoint.tls { 443 } else { 80 };
        let host_header = if endpoint.port == default_port {
            endpoint.host.clone()
        } else {
            format!("{}:{}", endpoint.host, endpoint.port)
        };
        let payload = serde_json::to_vec(body).map_err(|e| e.to_string())?;
        let mut req = Request::post(endpoint.path.as_str())
            .header(HOST, host_header)
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "text/event-stream")
            .header(USER_AGENT, concat!("Setu/", env!("CARGO_PKG_VERSION")))
            .body(Full::new(Bytes::from(payload)))
            .map_err(|e| e.to_string())?;
        let headers = req.headers_mut();
        if endpoint.kind == Kind::Anthropic {
            headers.insert(
                "anthropic-version",
                HeaderValue::from_static(ANTHROPIC_VERSION),
            );
        }
        if let Some(k) = key {
            let k = check_key(k)?;
            let (name, value) = match endpoint.kind {
                Kind::OpenAi => (
                    AUTHORIZATION.as_str(),
                    Zeroizing::new(format!("Bearer {k}")),
                ),
                Kind::Anthropic => ("x-api-key", Zeroizing::new(k.to_string())),
            };
            let mut value = HeaderValue::from_str(&value)
                .map_err(|_| "that does not look like an API key".to_string())?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
        let resp = tokio::time::timeout(IDLE_TIMEOUT, sender.send_request(req))
            .await
            .map_err(|_| "the model did not start answering in time".to_string())?
            .map_err(|e| format!("the request failed: {e}"))?;
        let status = resp.status();
        let json = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("application/json"));
        let mut body = resp.into_body();
        let mut read = 0usize;
        if !status.is_success() {
            let mut text = Vec::new();
            while text.len() < MAX_ERROR {
                match tokio::time::timeout(CONNECT_TIMEOUT, body.frame()).await {
                    Ok(Some(Ok(f))) => {
                        if let Ok(d) = f.into_data() {
                            text.extend_from_slice(&d);
                        }
                    }
                    _ => break,
                }
            }
            let raw = String::from_utf8_lossy(&text);
            let said = serde_json::from_str::<serde_json::Value>(&raw)
                .ok()
                .and_then(|v| error_message(&v))
                .unwrap_or_else(|| raw.to_string());
            let said = clean_error(&said, key);
            let lead = match status.as_u16() {
                401 | 403 => "the API key was refused".to_string(),
                404 => "the server has no such API or model (check the address and model name)"
                    .to_string(),
                429 => "the server says too many requests or the quota is used up".to_string(),
                c => format!("the model's server answered {c}"),
            };
            return Err(if said.is_empty() {
                lead
            } else {
                format!("{lead}: {said}")
            });
        }
        if json {
            let mut all = Vec::new();
            loop {
                match tokio::time::timeout(IDLE_TIMEOUT, body.frame()).await {
                    Err(_) => return Err("the model stopped answering".into()),
                    Ok(None) => break,
                    Ok(Some(Err(e))) => return Err(format!("the answer was cut off: {e}")),
                    Ok(Some(Ok(f))) => {
                        if let Ok(d) = f.into_data() {
                            all.extend_from_slice(&d);
                            if all.len() > MAX_ANSWER {
                                return Err("the answer was too long".into());
                            }
                        }
                    }
                }
            }
            let v: serde_json::Value = serde_json::from_slice(&all)
                .map_err(|_| "the server's answer was not understood".to_string())?;
            return match whole(endpoint.kind, &v) {
                Some(t) => {
                    on_text(&t);
                    Ok(())
                }
                None => Err(error_message(&v)
                    .map(|m| clean_error(&m, key))
                    .unwrap_or_else(|| "the server's answer had no text".into())),
            };
        }
        let mut parser = SseParser::default();
        let mut got_text = false;
        let mut handle =
            |events: Vec<crate::stream::Event>, got: &mut bool| -> Option<Result<(), String>> {
                for ev in events {
                    match decode(endpoint.kind, &ev) {
                        Delta::Text(t) => {
                            *got = true;
                            on_text(&t);
                        }
                        Delta::Done => return Some(Ok(())),
                        Delta::Error(m) => {
                            return Some(Err(format!("the model failed: {}", clean_error(&m, key))))
                        }
                        Delta::Nothing => {}
                    }
                }
                None
            };
        loop {
            match tokio::time::timeout(IDLE_TIMEOUT, body.frame()).await {
                Err(_) => return Err("the model stopped answering".into()),
                Ok(None) => break,
                Ok(Some(Err(e))) => return Err(format!("the answer was cut off: {e}")),
                Ok(Some(Ok(f))) => {
                    let Ok(d) = f.into_data() else { continue };
                    read += d.len();
                    if read > MAX_ANSWER {
                        return Err("the answer was too long".into());
                    }
                    if let Some(done) = handle(parser.push(&d), &mut got_text) {
                        return done;
                    }
                }
            }
        }
        if let Some(done) = handle(parser.finish(), &mut got_text) {
            return done;
        }
        if got_text {
            Ok(())
        } else {
            Err("the server closed the connection without an answer".into())
        }
    }
    .await;
    driver.abort();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Provider;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// A one-shot server: reads the request, answers with `response`, and
    /// hands back what it was sent.
    async fn serve(response: String) -> (Endpoint, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.expect("accept");
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            // Read until the body (Content-Length) is in.
            loop {
                let n = s.read(&mut buf).await.expect("read");
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&got).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length: ")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if got.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            s.write_all(response.as_bytes()).await.expect("write");
            s.shutdown().await.ok();
            String::from_utf8_lossy(&got).to_string()
        });
        let ep = Provider {
            kind: Kind::OpenAi,
            base_url: format!("http://127.0.0.1:{port}/v1"),
            model: "tiny".into(),
        }
        .endpoint()
        .expect("endpoint");
        (ep, task)
    }

    fn chunked(content_type: &str, parts: &[&str]) -> String {
        let mut r = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nTransfer-Encoding: chunked\r\n\r\n"
        );
        for p in parts {
            r.push_str(&format!("{:x}\r\n{p}\r\n", p.len()));
        }
        r.push_str("0\r\n\r\n");
        r
    }

    #[tokio::test]
    async fn streams_an_openai_answer() {
        let (ep, server) = serve(chunked(
            "text/event-stream",
            &[
                "data: {\"choices\":[{\"delta\":{\"content\":\"Run \"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"`ls`.\"}}]}\n\ndata: [DONE]\n\n",
            ],
        ))
        .await;
        let mut text = String::new();
        let body = serde_json::json!({"model": "tiny"});
        ask(&ep, Some("sk-test-key"), &body, |t| text.push_str(t))
            .await
            .expect("answer");
        assert_eq!(text, "Run `ls`.");
        let req = server.await.expect("server");
        assert!(req.starts_with("POST /v1/chat/completions HTTP/1.1"));
        assert!(req.contains("authorization: Bearer sk-test-key"));
        assert!(req.contains("accept: text/event-stream"));
        assert!(req.ends_with("{\"model\":\"tiny\"}"));
    }

    #[tokio::test]
    async fn errors_never_show_the_key() {
        let key = "sk-live-0123456789abcdef";
        let body = format!("{{\"error\":{{\"message\":\"Incorrect API key provided: {key}\"}}}}");
        let (ep, _server) = serve(format!(
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        ))
        .await;
        let err = ask(&ep, Some(key), &serde_json::json!({}), |_| {})
            .await
            .expect_err("refused");
        assert!(err.starts_with("the API key was refused"), "{err}");
        assert!(!err.contains(key), "{err}");
        assert!(err.contains("[redacted]"));
    }

    #[tokio::test]
    async fn a_whole_json_answer_is_accepted() {
        let body = r#"{"choices":[{"message":{"content":"ok"}}]}"#;
        let (ep, _server) = serve(format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        ))
        .await;
        let mut text = String::new();
        ask(&ep, None, &serde_json::json!({}), |t| text.push_str(t))
            .await
            .expect("answer");
        assert_eq!(text, "ok");
    }

    #[tokio::test]
    async fn an_empty_stream_is_an_error() {
        let (ep, _server) = serve(chunked("text/event-stream", &[": keep-alive\n\n"])).await;
        let err = ask(&ep, None, &serde_json::json!({}), |_| {})
            .await
            .expect_err("no answer");
        assert!(err.contains("without an answer"));
    }

    #[test]
    fn keys_are_checked() {
        assert!(check_key("").is_err());
        assert!(check_key("a b").is_err());
        assert!(check_key("ключ").is_err());
        assert_eq!(check_key(" sk-abc ").ok(), Some("sk-abc"));
    }
}

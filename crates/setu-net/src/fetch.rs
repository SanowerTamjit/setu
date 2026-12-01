//! A small, capped HTTPS download, for files a person asked for by link
//! (a pack from a `setu://install` link).
//!
//! - `https://` only, checked against the system's trusted roots. Plain
//!   `http://` is accepted only for this computer (`localhost`, `127.0.0.1`,
//!   `::1`), for testing a pack before publishing it.
//! - No user name or password in the address, no redirects (a redirect is
//!   reported, not followed, so a link cannot quietly lead elsewhere).
//! - Only status 200; the body is capped and the whole download has a time
//!   limit.

use bytes::Bytes;
use http_body_util::{BodyExt as _, Empty};
use hyper::header::{ACCEPT, CONTENT_LENGTH, HOST, LOCATION, USER_AGENT};
use hyper::Request;
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use url::{Host, Url};

/// Longest address accepted.
pub const MAX_URL: usize = 2048;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// An address that passed [`check_url`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checked {
    pub url: Url,
    tls: bool,
    host: String,
    port: u16,
}

impl Checked {
    /// `host` or `host:port`, for showing where a file comes from.
    pub fn place(&self) -> String {
        match self.url.port() {
            Some(p) => format!("{}:{p}", self.host),
            None => self.host.clone(),
        }
    }
}

fn is_loopback(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(d) => d.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    }
}

/// Checks an address before anything is sent.
pub fn check_url(text: &str) -> Result<Checked, String> {
    let text = text.trim();
    if text.len() > MAX_URL {
        return Err("the address is too long".into());
    }
    let url = Url::parse(text).map_err(|_| "not a web address".to_string())?;
    let host = url.host().ok_or("the address has no server name")?;
    let tls = match url.scheme() {
        "https" => true,
        "http" if is_loopback(&host) => false,
        "http" => {
            return Err(
                "only https:// addresses are allowed (http:// only for this computer)".into(),
            )
        }
        other => {
            return Err(format!(
                "`{other}:` addresses are not allowed; use https://"
            ))
        }
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err("the address must not contain a user name or password".into());
    }
    let host_text = match &host {
        Host::Domain(d) => d.to_string(),
        Host::Ipv4(ip) => ip.to_string(),
        Host::Ipv6(ip) => ip.to_string(),
    };
    let port = url
        .port_or_known_default()
        .ok_or("the address has no port")?;
    Ok(Checked {
        url: url.clone(),
        tls,
        host: host_text,
        port,
    })
}

fn tls_config() -> Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    Arc::clone(CONFIG.get_or_init(|| {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut config = match rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
        {
            Ok(b) => b
                .with_root_certificates(crate::tls::system_roots())
                .with_no_client_auth(),
            Err(_) => rustls::ClientConfig::builder()
                .with_root_certificates(crate::tls::system_roots())
                .with_no_client_auth(),
        };
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Arc::new(config)
    }))
}

/// Downloads `address`: at most `max_bytes`, within `limit`.
pub async fn get(address: &Checked, max_bytes: usize, limit: Duration) -> Result<Vec<u8>, String> {
    tokio::time::timeout(limit, get_inner(address, max_bytes))
        .await
        .map_err(|_| format!("{} did not send the file in time", address.place()))?
}

async fn get_inner(a: &Checked, max_bytes: usize) -> Result<Vec<u8>, String> {
    let place = a.place();
    let tcp = tokio::time::timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((a.host.as_str(), a.port)),
    )
    .await
    .map_err(|_| format!("{place} did not answer in time"))?
    .map_err(|e| format!("could not reach {place}: {e}"))?;
    if a.tls {
        let name = ServerName::try_from(a.host.clone())
            .map_err(|_| format!("{:?} is not a valid server name", a.host))?;
        let tls = tokio_rustls::TlsConnector::from(tls_config())
            .connect(name, tcp)
            .await
            .map_err(|e| format!("secure connection to {place} failed: {e}"))?;
        exchange(tls, a, max_bytes).await
    } else {
        exchange(tcp, a, max_bytes).await
    }
}

/// Text from a server, made safe to show: printable ASCII, short.
fn shown(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_ascii_graphic() || *c == ' ')
        .take(200)
        .collect()
}

async fn exchange<IO>(io: IO, a: &Checked, max_bytes: usize) -> Result<Vec<u8>, String>
where
    IO: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let place = a.place();
    let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(io))
        .await
        .map_err(|e| format!("could not talk to {place}: {e}"))?;
    let driver = tokio::spawn(async move {
        let _ = conn.await;
    });
    let result = async {
        let mut target = a.url.path().to_string();
        if let Some(q) = a.url.query() {
            target.push('?');
            target.push_str(q);
        }
        let req = Request::get(target)
            .header(HOST, place.as_str())
            .header(USER_AGENT, concat!("Setu/", env!("CARGO_PKG_VERSION")))
            .header(ACCEPT, "*/*")
            .body(Empty::<Bytes>::new())
            .map_err(|e| e.to_string())?;
        let resp = sender
            .send_request(req)
            .await
            .map_err(|e| format!("the download failed: {e}"))?;
        let status = resp.status();
        if status.is_redirection() {
            let to = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(shown)
                .unwrap_or_default();
            return Err(format!(
                "{place} sent the download elsewhere ({to}); Setu does not follow that. Ask for a direct link"
            ));
        }
        if status.as_u16() != 200 {
            return Err(format!("{place} answered {}", shown(&status.to_string())));
        }
        let declared = resp
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok());
        if declared.is_some_and(|n| n > max_bytes as u64) {
            return Err(format!("the file is larger than {} KB", max_bytes / 1024));
        }
        let mut body = resp.into_body();
        let mut out = Vec::new();
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|e| format!("the download was cut off: {e}"))?;
            if let Ok(data) = frame.into_data() {
                if out.len() + data.len() > max_bytes {
                    return Err(format!("the file is larger than {} KB", max_bytes / 1024));
                }
                out.extend_from_slice(&data);
            }
        }
        Ok(out)
    }
    .await;
    driver.abort();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio::net::TcpListener;

    #[test]
    fn checks_addresses() {
        assert!(check_url("https://example.com/a.setupack").is_ok());
        assert!(check_url("http://127.0.0.1:8000/a").is_ok());
        assert!(check_url("http://localhost/a").is_ok());
        assert!(check_url("http://[::1]:9/a").is_ok());
        assert!(
            check_url("http://example.com/a").is_err(),
            "plain http elsewhere"
        );
        assert!(check_url("ftp://example.com/a").is_err());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("https://user:pw@example.com/a").is_err());
        assert!(check_url("https://user@example.com/a").is_err());
        assert!(check_url("not a url").is_err());
        let long = format!("https://example.com/{}", "a".repeat(MAX_URL));
        assert!(check_url(&long).is_err());
        assert_eq!(
            check_url("https://example.com:8443/a").expect("ok").place(),
            "example.com:8443"
        );
    }

    /// Serves one canned HTTP response on a loopback port.
    async fn serve(response: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            if let Ok((mut s, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf).await;
                let _ = s.write_all(&response).await;
                let _ = s.shutdown().await;
            }
        });
        format!("http://127.0.0.1:{port}/pack.setupack?v=1")
    }

    fn ok(body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[tokio::test]
    async fn downloads_a_file() {
        let url = serve(ok("hello")).await;
        let got = get(&check_url(&url).expect("url"), 1024, Duration::from_secs(5))
            .await
            .expect("get");
        assert_eq!(got, b"hello");
    }

    #[tokio::test]
    async fn refuses_redirects_errors_and_big_files() {
        let url = serve(
            b"HTTP/1.1 302 Found\r\nLocation: https://evil.example/x\r\nContent-Length: 0\r\n\r\n"
                .to_vec(),
        )
        .await;
        let err = get(&check_url(&url).expect("url"), 1024, Duration::from_secs(5))
            .await
            .expect_err("redirect");
        assert!(err.contains("does not follow"), "{err}");
        assert!(err.contains("evil.example"), "{err}");

        let url = serve(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec()).await;
        let err = get(&check_url(&url).expect("url"), 1024, Duration::from_secs(5))
            .await
            .expect_err("404");
        assert!(err.contains("404"), "{err}");

        let url = serve(ok(&"x".repeat(2000))).await;
        assert!(
            get(&check_url(&url).expect("url"), 1024, Duration::from_secs(5))
                .await
                .is_err()
        );

        // No Content-Length: the cap still holds while reading.
        let url = serve(
            format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{}",
                "x".repeat(4000)
            )
            .into_bytes(),
        )
        .await;
        assert!(
            get(&check_url(&url).expect("url"), 1024, Duration::from_secs(5))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn gives_up_on_a_slow_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            // Accepts, then never answers.
            let _held = listener.accept().await;
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        let url = format!("http://127.0.0.1:{port}/x");
        let err = get(
            &check_url(&url).expect("url"),
            1024,
            Duration::from_millis(300),
        )
        .await
        .expect_err("slow");
        assert!(err.contains("in time"), "{err}");
    }
}

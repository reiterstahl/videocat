//! Requests with the current Companion's patience: a minute each, three attempts.

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use ureq::Agent;
use ureq::tls::{RootCerts, TlsConfig};
use videocat_core::cancel::{Cancel, Cancelled};
use videocat_core::patience::{Patience, wait_for};

use crate::connection::Connection;

const LIMIT: Duration = Duration::from_secs(60);
const ATTEMPTS: u32 = 3;
const LARGEST_ANSWER: u64 = 256 << 20;

/// What the server takes as an identifier; anything else could become another address.
pub(crate) fn is_identifier(text: &str) -> bool {
    let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte);
    let starts_well = text.starts_with(|first: char| first.is_ascii_alphanumeric());
    starts_well && text.len() <= 128 && text.bytes().all(plain)
}

/// Every address that only reads: see «Changes something» in `CONTRACT.md`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Question {
    ScanIndex,
    FramesToMake,
    FingerprintsToMake,
}

impl Question {
    fn path(self, disk_id: &str) -> Option<String> {
        if !is_identifier(disk_id) {
            return None;
        }
        let what = match self {
            Self::ScanIndex => "scan-index",
            Self::FramesToMake => "thumbnail-repair-queue?widths=1&cuts=1",
            Self::FingerprintsToMake => "fingerprint-repair-queue",
        };
        Some(format!("/api/agent/disks/{disk_id}/{what}"))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// The server has no drive with that identifier.
    UnknownDrive,
    /// A server older than this request.
    UnknownRequest,
    Cancelled,
    /// In words, for the window. Never the credential.
    Said(String),
}

impl From<Cancelled> for Failure {
    fn from(_: Cancelled) -> Self {
        Self::Cancelled
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str(match self {
            Self::UnknownDrive => "El servidor no conoce este disco.",
            Self::UnknownRequest => "El servidor no reconoce este pedido (404): es de una versión anterior.",
            Self::Cancelled => "Se detuvo.",
            Self::Said(said) => said,
        })
    }
}

/// An attempt that did not work and will be made again.
pub struct Retry<'a> {
    pub attempt: u32,
    pub attempts: u32,
    /// Without the server's name.
    pub path: &'a str,
    pub problem: &'a str,
    pub wait: Duration,
}

pub(crate) struct Body {
    pub kind: String,
    pub bytes: Vec<u8>,
}

pub(crate) struct Request {
    pub path: String,
    /// `None`: it only asks.
    pub body: Option<Body>,
}

enum Answer {
    Good(Value),
    Final(Failure),
    TryAgain(String),
}

pub struct Client {
    agent: Agent,
    connection: Arc<Connection>,
    on_retry: Box<dyn Fn(Retry) + Send + Sync>,
}

fn said_by(body: &str) -> String {
    let message = serde_json::from_str::<Value>(body).ok();
    let message = message.as_ref().and_then(|body| body.get("message")?.as_str());
    message.unwrap_or_default().chars().take(200).collect()
}

#[allow(clippy::disallowed_methods)] // only `Scribe` makes a request with a body
fn ask_once(agent: &Agent, connection: &Connection, request: &Request) -> Answer {
    let url = format!("{}{}", connection.server, request.path);
    let authorization = format!("Bearer {}", connection.credential);
    let companion = connection.companion_id.as_deref();
    const COMPANION: &str = "X-VideoCat-Companion-Id";
    let sent = match &request.body {
        None => {
            let mut asking = agent.get(url).header("Authorization", authorization);
            if let Some(id) = companion {
                asking = asking.header(COMPANION, id);
            }
            asking.call()
        }
        Some(body) => {
            let mut telling = agent.post(url).header("Authorization", authorization);
            if let Some(id) = companion {
                telling = telling.header(COMPANION, id);
            }
            telling.header("Content-Type", &body.kind).send(&body.bytes[..])
        }
    };
    let mut response = match sent {
        Ok(response) => response,
        Err(error) => return Answer::TryAgain(format!("No pude hablar con el servidor: {error}")),
    };
    let status = response.status().as_u16();
    let body = match response.body_mut().with_config().limit(LARGEST_ANSWER).read_to_string() {
        Ok(body) => body,
        Err(error) => return Answer::TryAgain(format!("La respuesta del servidor se cortó: {error}")),
    };
    let said = || format!("El servidor respondió {status}: {}", said_by(&body));
    match status {
        200 => serde_json::from_str(&body).map_or_else(
            |_| Answer::Final(Failure::Said("El servidor respondió algo que no es JSON.".into())),
            Answer::Good,
        ),
        401 | 403 => Answer::Final(Failure::Said(format!(
            "El servidor no aceptó la credencial del Companion ({status})."
        ))),
        404 if said_by(&body) == "Disk not found" => Answer::Final(Failure::UnknownDrive),
        404 if said_by(&body).starts_with("Route ") => Answer::Final(Failure::UnknownRequest),
        408 | 429 => Answer::TryAgain(said()),
        507 => Answer::Final(Failure::Said(said())),
        500.. => Answer::TryAgain(said()),
        _ => Answer::Final(Failure::Said(said())),
    }
}

impl Client {
    /// `name`: the program, as the server sees it.
    pub fn new(connection: Connection, name: &str, on_retry: impl Fn(Retry) + Send + Sync + 'static) -> Self {
        let tls = TlsConfig::builder()
            .root_certs(RootCerts::PlatformVerifier)
            .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .build();
        let agent = Agent::config_builder()
            .tls_config(tls)
            .timeout_global(Some(LIMIT))
            .http_status_as_error(false)
            // The credential is only for the server it was made for.
            .max_redirects(0)
            .max_redirects_will_error(false)
            .proxy(None)
            .user_agent(format!("{name}/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .new_agent();
        Self {
            agent,
            connection: Arc::new(connection),
            on_retry: Box::new(on_retry),
        }
    }

    pub fn ask(&self, question: Question, disk_id: &str, cancel: &Cancel) -> Result<Value, Failure> {
        let Some(path) = question.path(disk_id) else {
            return Err(Failure::Said("El identificador de este disco no es válido.".into()));
        };
        self.insist(Request { path, body: None }, cancel)
    }

    pub(crate) fn insist(&self, request: Request, cancel: &Cancel) -> Result<Value, Failure> {
        let mut patience = Patience::new(cancel.clone());
        let request = Arc::new(request);
        let mut problem = String::new();
        for attempt in 1..=ATTEMPTS {
            let (agent, connection, asked) = (self.agent.clone(), self.connection.clone(), request.clone());
            // A little longer than the request's own limit, so that its reason arrives.
            let answer = patience.within(LIMIT + Duration::from_secs(5), move || {
                ask_once(&agent, &connection, &asked)
            })?;
            match answer {
                Some(Answer::Good(value)) => return Ok(value),
                Some(Answer::Final(failure)) => return Err(failure),
                Some(Answer::TryAgain(said)) => problem = said,
                None => problem = "El servidor no respondió a tiempo.".into(),
            }
            if attempt < ATTEMPTS {
                let wait = Duration::from_millis(800) * attempt;
                (self.on_retry)(Retry {
                    attempt,
                    attempts: ATTEMPTS,
                    path: &request.path,
                    problem: &problem,
                    wait,
                });
                let (_keep, never) = std::sync::mpsc::channel::<()>();
                wait_for(&never, wait, cancel)?;
            }
        }
        Err(Failure::Said(problem))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc::{Receiver, channel};
    use std::thread;

    /// Answers each connection with the next of `answers` and tells what it was asked, the body last.
    pub fn server(answers: &'static [&'static str]) -> (String, Receiver<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (tell, asked) = channel();
        thread::spawn(move || {
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reading = BufReader::new(stream.try_clone().unwrap());
                let mut request: Vec<String> = reading
                    .by_ref()
                    .lines()
                    .map_while(Result::ok)
                    .take_while(|line| !line.is_empty())
                    .collect();
                let length = request.iter().find_map(|line| {
                    let (name, value) = line.split_once(": ")?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.parse().unwrap())
                });
                if let Some(length) = length {
                    let mut body = vec![0; length];
                    reading.read_exact(&mut body).unwrap();
                    request.push(String::from_utf8_lossy(&body).into_owned());
                }
                let _ = tell.send(request);
                let (status, body) = answer.split_once('|').unwrap();
                let length = body.len();
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                )
                .unwrap();
            }
        });
        (address, asked)
    }

    pub fn client(server: String) -> Client {
        let connection = Connection {
            server,
            credential: "secreto".into(),
            companion_id: Some("quien".into()),
        };
        Client::new(connection, "prueba", |_| {})
    }

    #[test]
    fn asks_with_the_credential_and_insists_when_it_is_worth_it() {
        let (address, asked) = server(&["500 X|{}", "200 OK|{\"files\":[]}"]);
        let answer = client(address).ask(Question::ScanIndex, "d-1", &Cancel::default());
        assert_eq!(answer, Ok(serde_json::json!({ "files": [] })));
        let requests: Vec<Vec<String>> = asked.iter().collect();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[1][0], "GET /api/agent/disks/d-1/scan-index HTTP/1.1");
        let has = |line: &str| requests[1].iter().any(|item| item.eq_ignore_ascii_case(line));
        assert!(has("authorization: Bearer secreto") && has("x-videocat-companion-id: quien"));
    }

    #[test]
    fn a_final_answer_is_not_asked_again_and_never_tells_the_credential() {
        for (answers, expected) in [
            (&["401 X|{\"message\":\"Invalid agent credentials\"}"][..], "no aceptó"),
            (&["302 X|"][..], "302"),
            (&["404 X|{\"message\":\"otra cosa\"}"][..], "404"),
        ] {
            let (address, asked) = server(answers);
            let Err(Failure::Said(said)) = client(address).ask(Question::FramesToMake, "d", &Cancel::default()) else {
                panic!("{expected}");
            };
            assert!(said.contains(expected) && !said.contains("secreto"), "{said}");
            assert_eq!(asked.iter().count(), 1);
        }
        let (address, _asked) = server(&["404 X|{\"message\":\"Disk not found\"}"]);
        let answer = client(address).ask(Question::ScanIndex, "d", &Cancel::default());
        assert_eq!(answer, Err(Failure::UnknownDrive));
        let (address, _asked) = server(&["404 X|{\"message\":\"Route GET:/x not found\"}"]);
        let answer = client(address).ask(Question::ScanIndex, "d", &Cancel::default());
        assert_eq!(answer, Err(Failure::UnknownRequest));
    }

    #[test]
    fn an_odd_identifier_cannot_become_another_address() {
        for odd in ["", "..", "a/b", "a?x", "a#x", "a b", "../scan/start", "ñ"] {
            assert_eq!(Question::ScanIndex.path(odd), None, "{odd}");
        }
    }
}

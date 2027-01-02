//! The requests of a scan that change the catalog (`CONTRACT.md`, stage 3). Only the scanner may open
//! a [`Scribe`]: `clippy.toml` refuses it to everything else, VideoCAT Lector included.

use std::fmt::Write;

use serde_json::Value;
use videocat_core::cancel::Cancel;

use crate::client::{Body, Client, Failure, Request, is_identifier};

/// What a scan tells the catalog. The ones with a scan carry the identifier the server gave it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change<'a> {
    RegisterDrive,
    StartScan,
    Videos,
    Problems,
    Moved { scan: &'a str },
    Seen { scan: &'a str },
    FinishScan,
}

impl Change<'_> {
    fn path(self) -> Option<String> {
        let of_scan = |scan: &str, what: &str| is_identifier(scan).then(|| format!("/api/agent/scans/{scan}/{what}"));
        match self {
            Self::RegisterDrive => Some("/api/agent/register-disk".into()),
            Self::StartScan => Some("/api/agent/scan/start".into()),
            Self::Videos => Some("/api/agent/files/batch".into()),
            Self::Problems => Some("/api/agent/errors/batch".into()),
            Self::Moved { scan } => of_scan(scan, "relocate"),
            Self::Seen { scan } => of_scan(scan, "seen"),
            Self::FinishScan => Some("/api/agent/scan/finish".into()),
        }
    }
}

/// One frame of a video.
pub struct Frame<'a> {
    pub disk_id: &'a str,
    pub relative: &'a str,
    pub kind: &'a str,
    /// As JavaScript writes the number.
    pub seconds: String,
    pub width: u32,
    pub jpeg: &'a [u8],
}

pub struct Scribe<'a>(&'a Client);

impl<'a> Scribe<'a> {
    pub fn open(client: &'a Client) -> Self {
        Self(client)
    }

    pub fn tell(&self, change: Change, body: &Value, cancel: &Cancel) -> Result<Value, Failure> {
        let Some(path) = change.path() else {
            return Err(Failure::Said(
                "El servidor dio un identificador que no es válido.".into(),
            ));
        };
        let body = Body {
            kind: "application/json".into(),
            bytes: body.to_string().into_bytes(),
        };
        let request = Request { path, body: Some(body) };
        self.0.insist(request, cancel)
    }

    pub fn store(&self, frame: &Frame, cancel: &Cancel) -> Result<(), Failure> {
        let request = Request {
            path: "/api/agent/thumbnails/upload".into(),
            body: Some(form(frame)),
        };
        self.0.insist(request, cancel).map(|_| ())
    }
}

/// The frame as a browser's form would send it.
fn form(frame: &Frame) -> Body {
    // Longer than any text the form carries could repeat by chance, and checked all the same.
    let mut boundary = String::from("----videocat-frame-7d9c1e4b");
    let holds = |bytes: &[u8], mark: &str| bytes.windows(mark.len()).any(|part| part == mark.as_bytes());
    while holds(frame.jpeg, &boundary) || holds(frame.relative.as_bytes(), &boundary) {
        boundary.push('x');
    }
    let fields = [
        ("diskId", frame.disk_id),
        ("relativePath", frame.relative),
        ("kind", frame.kind),
        ("timestampSeconds", &frame.seconds),
        ("targetWidth", &frame.width.to_string()),
    ];
    let mut head = String::new();
    for (name, value) in fields {
        let _ = write!(
            head,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
        );
    }
    let _ = write!(
        head,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n",
        frame.kind
    );
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(frame.jpeg);
    bytes.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    Body {
        kind: format!("multipart/form-data; boundary={boundary}"),
        bytes,
    }
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)] // what is tested here is the scribe itself
mod tests {
    use super::*;
    use crate::client::tests::{client, server};
    use serde_json::json;

    #[test]
    fn sends_the_body_again_when_it_insists() {
        let (address, asked) = server(&["503 X|{}", "200 OK|{\"relocated\":[\"a\"]}"]);
        let client = client(address);
        let answer = Scribe::open(&client).tell(
            Change::Moved { scan: "s-1" },
            &json!({ "moves": [1] }),
            &Cancel::default(),
        );
        assert_eq!(answer, Ok(json!({ "relocated": ["a"] })));
        let requests: Vec<Vec<String>> = asked.iter().collect();
        assert_eq!(requests.len(), 2);
        for request in requests {
            assert_eq!(request[0], "POST /api/agent/scans/s-1/relocate HTTP/1.1");
            assert!(
                request
                    .iter()
                    .any(|line| line.eq_ignore_ascii_case("content-type: application/json"))
            );
            assert!(
                request
                    .iter()
                    .any(|line| line.eq_ignore_ascii_case("content-length: 13"))
            );
            assert_eq!(request.last().unwrap(), "{\"moves\":[1]}");
        }
    }

    #[test]
    fn a_scan_identifier_cannot_become_another_address() {
        for odd in ["", "../start", "a/b", "a?x"] {
            assert_eq!(Change::Seen { scan: odd }.path(), None, "{odd}");
        }
    }

    #[test]
    fn the_form_has_a_mark_that_the_picture_does_not() {
        let frame = Frame {
            disk_id: "d",
            relative: "Bodas/ñ \"1\".mp4",
            kind: "frame_01",
            seconds: "0.1".into(),
            width: 640,
            jpeg: b"\xff\xd8----videocat-frame-7d9c1e4b\xff",
        };
        let body = form(&frame);
        let text = String::from_utf8_lossy(&body.bytes);
        assert!(body.kind.ends_with("boundary=----videocat-frame-7d9c1e4bx"));
        assert!(text.contains("name=\"relativePath\"\r\n\r\nBodas/ñ \"1\".mp4\r\n"));
        assert!(text.ends_with("\r\n------videocat-frame-7d9c1e4bx--\r\n"));
    }
}
